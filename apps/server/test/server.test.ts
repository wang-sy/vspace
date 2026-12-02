import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@vspace/core';
import { createTestDb } from '@vspace/core/testing';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter } from '../src/im/adapter.ts';
import { issueApiToken } from '../src/auth/session.ts';
import { sha256 } from '../src/auth/crypto.ts';
import { processOutbox, startWorker } from '../src/notify/worker.ts';
import { planDelivery } from '../src/notify/rules.ts';

type App = ReturnType<typeof createApp>;

let db: core.Db;
let app: App;
let im: NoopAdapter;
const config = loadConfig({ PUBLIC_URL: 'http://vspace.test', AUTH_DEV_LOGIN: 'true' });

it('默认仅监听本机，允许显式指定监听地址', () => {
  expect(loadConfig({}).host).toBe('127.0.0.1');
  expect(loadConfig({ HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
});

it('关闭通知时不启动轮询，也不消费待处理 Outbox', async () => {
  const before = await db.outbox.count({ where: { status: 'pending' } });
  const timer = vi.spyOn(globalThis, 'setTimeout');
  try {
    const stop = startWorker({ db, im, config: { ...config, notificationsEnabled: false } });
    expect(timer).not.toHaveBeenCalled();
    stop();
    expect(await db.outbox.count({ where: { status: 'pending' } })).toBe(before);
  } finally {
    timer.mockRestore();
  }
});

beforeAll(async () => {
  db = await createTestDb();
  im = new (class extends NoopAdapter { override readonly name = 'test'; })();
  app = createApp({ db, config, im });
});

async function login(username: string): Promise<string> {
  const res = await app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username }),
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie') ?? '';
  return cookie.split(';')[0]!;
}

function json(cookieOrToken: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): RequestInit {
  const auth: Record<string, string> = cookieOrToken.startsWith('vs_')
    ? { authorization: `Bearer ${cookieOrToken}` }
    : { cookie: cookieOrToken };
  return {
    method,
    headers: { 'content-type': 'application/json', ...auth },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

it('only signed-in members can read cached avatars by their exact content address', async () => {
  const avatarDir = await mkdtemp(join(tmpdir(), 'vspace-avatars-'));
  try {
    const image = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
    const file = createHash('sha256').update(image).digest('hex') + '.webp';
    await writeFile(join(avatarDir, file), image);
    const local = createApp({ db, im, config: { ...config, avatarDir } });
    const path = '/api/avatars/' + file;
    expect((await local.request(path)).status).toBe(401);
    const auth = json(await login('头像验收'));
    const res = await local.request(path, auth);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toContain('private');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(image);
    expect((await local.request('/api/avatars/' + '0'.repeat(64) + '.webp', auth)).status).toBe(404);
    expect((await local.request('/api/avatars/secrets.txt', auth)).status).toBe(404);
  } finally {
    await rm(avatarDir, { recursive: true, force: true });
  }
});

it('existing dev login preserves the entire user and only creates a session', async () => {
  const user = await db.user.create({ data: { imUserId: 'dev_existing-check', name: '原资料', email: 'existing@example.test', avatarUrl: 'https://example.test/avatar', tenantKey: 'tenant' } });
  const counts = await Promise.all([db.user.count(), db.session.count(), db.outbox.count(), db.comment.count()]);
  await login('existing-check');
  expect(await db.user.findUniqueOrThrow({ where: { id: user.id } })).toEqual(user);
  expect(await Promise.all([db.user.count(), db.session.count(), db.outbox.count(), db.comment.count()])).toEqual([counts[0], counts[1]! + 1, counts[2], counts[3]]);
  const session = await db.session.findFirstOrThrow({ where: { userId: user.id } });
  expect(session.userId).toBe(user.id);
});

it('同名普通和专用凭据有独立的审计、通知和来源读取语义', async () => {
  vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');
  try {
    const user = await core.upsertUser(db, { imUserId: 'test_import_auth', name: '来源测试' });
    const actor = { userId: user.id, via: 'web' as const, clientName: null };
    const req = await core.createRequirement({ db, actor }, { title: '合成来源边界' });
    const node = { type: 'requirement', id: req.id };
    const issue = () => issueApiToken({ db, config, im }, { userId: user.id, kind: 'cli', clientName: 'Copywriter 历史导入' });
    const regular = (await issue()).accessToken;
    const importer = (await issue()).accessToken;
    const row = await db.apiToken.findUniqueOrThrow({ where: { tokenHash: sha256(importer) } });
    const local = createApp({ db, im, config: { ...config, historyImportTokenId: row.id } });
    for (const [token, trusted] of [[regular, false], [importer, true]] as const) {
      const response = await local.request('/api/comments', json(token, { node, body: '合成评论' }));
      expect(response.ok).toBe(true);
      const comment = await response.json() as core.Comment;
      expect(comment.restrictedSource).toBe(trusted);
      expect(comment.body).toBe(trusted ? '历史来源 · 来源受限' : '合成评论');
      expect(comment.clientName).toBe(trusted ? null : 'Copywriter 历史导入');
      const outbox = await db.outbox.findFirstOrThrow({ where: { commentId: comment.id } });
      expect(outbox.status).toBe(trusted ? 'skipped' : 'pending');
    }
    const edit = await local.request('/api/requirements/' + req.id, json(regular, { status: 'planned' }, 'PATCH'));
    expect(edit.ok).toBe(true);
    const updated = await edit.json() as core.RequirementDetail;
    expect(updated.statusHistory.map(period => period.status)).toEqual(['backlog', 'planned']);
    const legacy = await db.comment.create({ data: {
      nodeType: node.type, nodeId: req.id, kind: 'system', via: 'agent', clientName: '历史导入',
      event: JSON.stringify({ kind: 'changed', changes: [{ field: 'description', from: '', to: 'synthetic-private-field' }] }),
    } });
    expect(await planDelivery(db, legacy, config.publicUrl)).toEqual({ direct: [], chats: [] });
    const rest = await local.request('/api/history?type=requirement&id=' + req.id, json(regular));
    expect(rest.status).toBe(200);
    const history = await rest.text();
    expect(history).toContain('created');
    expect(history).not.toContain('synthetic-private-field');
    const mcp = await local.request('/mcp', {
      ...json(regular, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_history', arguments: { node } } }),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + regular },
    });
    expect(mcp.status).toBe(200);
    const result = await mcp.text();
    expect(result).toContain('created');
    expect(result).not.toContain('synthetic-private-field');
  } finally {
    vi.unstubAllEnvs();
  }
});

describe('REST', () => {
  it('requires login', async () => {
    const res = await app.request('/api/topics');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'unauthorized', message: '请先登录' } });
  });

  it('匿名业务接口统一返回 401', async () => {
    const routes: [string, string][] = [
      ['GET', '/api/member-roles'], ['GET', '/api/me'], ['PATCH', '/api/me'], ['GET', '/api/me/items'],
      ...['users', 'topics', 'overview', 'aggregate', 'activity', 'search', 'ideas', 'requirements', 'cleanup-candidates', 'tasks', 'tags', 'comments', 'history', 'tools', 'tokens'].map((x): [string, string] => ['GET', `/api/${x}`]),
      ...['topics', 'topics/merge', 'ideas', 'requirements', 'requirements/finish', 'requirements/example/confirm-active', 'tasks', 'members/change', 'links', 'links/remove', 'tags', 'tags/merge', 'comments', 'tools/missing', 'oauth/decision'].map((x): [string, string] => ['POST', `/api/${x}`]),
      ...['topics', 'ideas', 'requirements', 'tasks', 'tags', 'comments'].map((x): [string, string] => ['PATCH', `/api/${x}/example`]),
      ...['topics/example', 'topics/example/merge-preview', 'ideas/example', 'requirements/example', 'tasks/example', 'tags/example/history', 'tags/example/items', 'comments/example', 'comments/example/versions', 'device/example', 'oauth/client'].map((x): [string, string] => ['GET', `/api/${x}`]),
      ...['ideas/example/convert', 'comments/example/retract', 'comments/example/resolve', 'device/example/approve', 'device/example/deny'].map((x): [string, string] => ['POST', `/api/${x}`]),
      ['DELETE', '/api/tokens/example'],
    ];
    for (const [method, path] of routes) expect((await app.request(path, { method })).status, `${method} ${path}`).toBe(401);
  });

  it('creates and lists topics, requirements and tasks', async () => {
    const cookie = await login('alice');
    const topic = (await (await app.request('/api/topics', json(cookie, { name: '增长' }))).json()) as core.Topic;
    const req = await app.request('/api/requirements', json(cookie, { title: '新用户引导', topicId: topic.id, tags: ['新手'] }));
    expect(req.status).toBe(201);
    const created = (await req.json()) as core.RequirementDetail;
    expect(created.topic?.name).toBe('增长');

    const list = (await (await app.request(`/api/requirements?topicId=${topic.id}&status=backlog`, json(cookie))).json()) as core.RequirementSummary[];
    expect(list.map((r) => r.title)).toEqual(['新用户引导']);

    const patched = await app.request(`/api/requirements/${created.id}`, json(cookie, { status: 'paused' }, 'PATCH'));
    expect(patched.status).toBe(400);
    expect(((await patched.json()) as { error: { message: string } }).error.message).toContain('原因');

    const task = await app.request('/api/tasks', json(cookie, { title: '画引导页', requirementId: created.id }));
    expect(task.status).toBe(201);
    const unclassified = (await (await app.request('/api/tasks?topicId=none', json(cookie))).json()) as unknown[];
    expect(unclassified).toHaveLength(0);
  });

  it('任务日期通过 REST 与工具接口校验', async () => {
    const cookie = await login('日期测试');
    const created = await app.request('/api/tasks', json(cookie, { title: '排期任务', plannedStartDate: '2026-12-01', dueDate: '2026-12-10' }));
    const task = (await created.json()) as core.TaskDetail;
    expect(task.plannedStartDate).toBe('2026-12-01');
    const bad = await app.request(`/api/tasks/${task.id}`, json(cookie, { dueDate: '2026-11-30' }, 'PATCH'));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { message: string } }).error.message).toContain('计划开始日期不能晚于截止日期');
    const updated = await app.request('/api/tools/update_task', json(cookie, { id: task.id, plannedStartDate: '2026-12-02' }));
    expect(((await updated.json()) as core.TaskDetail).plannedStartDate).toBe('2026-12-02');
  });

  it('校验错误使用中文说明', async () => {
    const cookie = await login('校验成员');
    const tooLong = await app.request('/api/requirements', json(cookie, { title: '长'.repeat(201) }));
    expect(((await tooLong.json()) as { error: { message: string } }).error.message).toContain('标题不能超过 200 字');
    const invalidStatus = await app.request('/api/requirements', json(cookie, { title: '事项', status: 'invalid' }));
    expect(((await invalidStatus.json()) as { error: { message: string } }).error.message).toContain('状态取值无效');
  });

  it('returns 404 for unknown resources', async () => {
    const cookie = await login('alice');
    const res = await app.request('/api/requirements/nope', json(cookie));
    expect(res.status).toBe(404);
  });
});

describe('CLI device login and tools', () => {
  it('issues a token after approval and calls tools', async () => {
    const start = (await (await app.request('/api/device/code', json('', { clientName: 'vspace CLI' }))).json()) as {
      deviceCode: string;
      userCode: string;
    };
    const pending = await app.request('/api/device/token', json('', { deviceCode: start.deviceCode }));
    expect(((await pending.json()) as { error: string }).error).toBe('authorization_pending');

    const cookie = await login('bob');
    const info = await app.request(`/api/device/${start.userCode}`, json(cookie));
    expect(((await info.json()) as { clientName: string }).clientName).toBe('vspace CLI');
    expect((await app.request(`/api/device/${start.userCode}/approve`, json(cookie, {}))).status).toBe(200);

    const done = (await (await app.request('/api/device/token', json('', { deviceCode: start.deviceCode }))).json()) as {
      accessToken: string;
      user: { name: string };
    };
    expect(done.user.name).toBe('bob');
    const again = await app.request('/api/device/token', json('', { deviceCode: start.deviceCode }));
    expect(again.status).toBe(400);

    const created = await app.request('/api/tools/create_task', json(done.accessToken, { title: '修登录' }));
    const task = (await created.json()) as { status: string; statusLabel: string; createdVia: string };
    expect(task.statusLabel).toBe('待开始');
    expect(task.createdVia).toBe('agent');

    const bad = await app.request('/api/tools/create_task', json(done.accessToken, {}));
    expect(bad.status).toBe(400);

    const tokens = (await (await app.request('/api/tokens', json(cookie))).json()) as { id: string }[];
    expect(tokens).toHaveLength(1);
    await app.request(`/api/tokens/${tokens[0]!.id}`, { method: 'DELETE', headers: { cookie } });
    const revoked = await app.request('/api/tools/list_tasks', json(done.accessToken, {}));
    expect(revoked.status).toBe(401);
  });
});

describe('MCP with OAuth', () => {
  it('runs the full authorization code + PKCE flow and calls a tool', async () => {
    const unauth = await app.request('/mcp', { method: 'POST' });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toContain('oauth-protected-resource');

    const meta = (await (await app.request('/.well-known/oauth-authorization-server')).json()) as {
      registration_endpoint: string;
    };
    expect(meta.registration_endpoint).toBe('http://vspace.test/oauth/register');

    const reg = (await (
      await app.request('/oauth/register', json('', { client_name: 'Claude', redirect_uris: ['http://127.0.0.1:9/cb'] }))
    ).json()) as { client_id: string };

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const params = {
      response_type: 'code',
      client_id: reg.client_id,
      redirect_uri: 'http://127.0.0.1:9/cb',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
    };
    const authorize = await app.request(`/oauth/authorize?${new URLSearchParams(params)}`);
    expect(authorize.status).toBe(302);
    expect(authorize.headers.get('location')).toMatch(/^\/oauth\/consent\?/);

    const cookie = await login('carol');
    const decision = (await (await app.request('/api/oauth/decision', json(cookie, { ...params, approve: true }))).json()) as {
      redirect: string;
    };
    const redirect = new URL(decision.redirect);
    expect(redirect.searchParams.get('state')).toBe('xyz');

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: redirect.searchParams.get('code')!,
      code_verifier: verifier,
      client_id: reg.client_id,
      redirect_uri: params.redirect_uri,
    });
    const tokenRes = await app.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const token = (await tokenRes.json()) as { access_token: string; refresh_token: string };
    expect(token.access_token).toMatch(/^vs_/);

    const reuse = await app.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    expect(reuse.status).toBe(400);

    const mcp = (body: unknown, accessToken = token.access_token) =>
      app.request('/mcp', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(body),
      });

    const init = await mcp({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    expect(init.status).toBe(200);
    const list = (await (await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((t) => t.name)).toContain('create_requirement');

    const call = (await (
      await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_idea', arguments: { title: '做个周报' } } })
    ).json()) as { result: { content: { text: string }[] } };
    const idea = JSON.parse(call.result.content[0]!.text) as { title: string; statusLabel: string };
    expect(idea).toMatchObject({ title: '做个周报', statusLabel: '待讨论' });

    const refreshed = (await (
      await app.request('/oauth/token', json('', { grant_type: 'refresh_token', refresh_token: token.refresh_token }))
    ).json()) as { access_token: string };
    expect((await mcp({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, token.access_token)).status).toBe(401);
    expect((await mcp({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, refreshed.access_token)).status).toBe(200);
  });
});

describe('notifications', () => {
  it('notifies reviewer, new assignee and mentioned users but never the actor', async () => {
    const appId = 'cli_notify_test';
    const notifyConfig = { ...config, feishu: { appId, appSecret: 'test', tenantKey: 'test' } };
    const userOf = async (name: string): Promise<core.Ctx> => {
      const u = await core.upsertUser(db, { imUserId: `ou_${name}`, name });
      await db.feishuIdentity.create({ data: { appId, userId: u.id, openId: u.imUserId, tenantKey: 'test' } });
      return { db, actor: { userId: u.id, via: 'web', clientName: null } };
    };
    const lead = await userOf('lead');
    const dev = await userOf('dev');
    const qa = await userOf('qa');
    await processOutbox({ db, im, config: notifyConfig });
    im.sent.length = 0;

    const task = await core.createTask(lead, { title: '接入支付', assigneeId: dev.actor.userId, reviewerId: qa.actor.userId });
    await core.updateTask(dev, { id: task.id, status: 'to_review' });
    await core.addComment(dev, { node: { type: 'task', id: task.id }, body: '@lead 帮忙看下' });
    await processOutbox({ db, im, config: notifyConfig });

    const titles = im.sent.map((s) => `${s.to} ${s.message.title}`);
    expect(titles).toContain('user:ou_qa 任务「接入支付」等你验收');
    expect(titles).toContain('user:ou_dev lead 把任务「接入支付」交给了你');
    expect(titles).toContain('user:ou_lead dev 在任务「接入支付」中提到了你');
    expect(titles.some((t) => t.startsWith('user:ou_dev') && t.includes('提到'))).toBe(false);
    expect(im.sent.every((s) => s.message.link?.url.startsWith('http://vspace.test/tasks/'))).toBe(true);
  });
  it('notifies every reviewer once, even with multiple duties', async () => {
    const lead = await core.upsertUser(db, { imUserId: 'multi_lead', name: '测试甲' });
    const first = await core.upsertUser(db, { imUserId: 'multi_first', name: '测试乙' });
    const second = await core.upsertUser(db, { imUserId: 'multi_second', name: '测试丙' });
    const ctx: core.Ctx = { db, actor: { userId: lead.id, via: 'web', clientName: null } };
    const task = await core.createTask(ctx, { title: '多人验收测试', members: [
      { user: first.id, duty: 'reviewer' }, { user: first.id, duty: 'member' }, { user: second.id, duty: 'reviewer' },
    ] });
    await core.updateTask(ctx, { id: task.id, status: 'to_review' });
    const comment = await db.comment.findFirstOrThrow({ where: { nodeType: 'task', nodeId: task.id, event: { contains: 'to_review' } } });
    const delivery = await planDelivery(db, comment, config.publicUrl);
    expect(delivery.direct.map((d) => d.userId).sort()).toEqual([first.id, second.id].sort());
  });

});

describe('聚合接口和 Agent 工具', () => {
  it('Agent 直接完成需求时提示保留的未完成任务', async () => {
    const cookie = await login('工具测试成员');
    const requirement = await (await app.request('/api/requirements', json(cookie, { title: '工具完成示例' }))).json() as core.RequirementDetail;
    await app.request('/api/tasks', json(cookie, { title: '待处理任务', requirementId: requirement.id }));
    const response = await app.request('/api/tools/update_requirement', json(cookie, { id: requirement.id, status: 'done' }));
    expect(response.status).toBe(200);
    const result = await response.json() as { warning?: string; tasks: { status: string }[] };
    expect(result.warning).toContain('1 个未完成任务');
    expect(result.tasks[0]?.status).toBe('todo');
  });
  it('概览默认不返回成员列表，仅明确选择成员时返回', async () => {
    const cookie = await login('虚构测试用户');
    const normal = await app.request('/api/overview', json(cookie));
    const data = await normal.json() as Record<string, unknown>;
    expect(data).not.toHaveProperty('people');
    expect(data).toHaveProperty('topics');
    const members = await app.request('/api/overview?groupBy=member', json(cookie));
    expect(await members.json()).toHaveProperty('people');
    const tool = await app.request('/api/tools/get_dashboard', json(cookie, {}));
    expect(await tool.json()).not.toHaveProperty('people');
  });
  it('支持筛选和时间线工具调用', async () => {
    const cookie = await login('虚构测试用户');
    const created = await app.request('/api/requirements', json(cookie, { title: '聚合接口样例', dueDate: '2020-01-01' }));
    expect(created.status).toBe(201);
    const result = await app.request('/api/aggregate?query=聚合接口样例&includeTasks=true', json(cookie));
    const data = await result.json() as { requirements: unknown[]; tasks: unknown[] };
    expect(data.requirements).toHaveLength(1);
    const timeline = await app.request('/api/tools/timeline', json(cookie, { query: '聚合接口样例' }));
    expect(timeline.status).toBe(200);
    const summary = await app.request('/api/tools/board_summary', json(cookie, { query: '聚合接口样例' }));
    expect(summary.status).toBe(200);
  });
});
