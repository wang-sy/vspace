import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as core from '@vspace/core';
import { createTestDb } from '@vspace/core/testing';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter } from '../src/im/adapter.ts';
import { issueApiToken } from '../src/auth/session.ts';
import { hmac, sha256 } from '../src/auth/crypto.ts';
import { toolMap } from '../src/tools.ts';

let db: core.Db;
let app: ReturnType<typeof createApp>;
let token: string;
let cookie: string;
let dir: string;
let cli: { main: (args: string[]) => Promise<unknown> };
const config = loadConfig({ AUTH_DEV_LOGIN: 'true', NOTIFICATIONS_ENABLED: 'false' });
const im = new NoopAdapter();
const oldEnv = process.env.NOTIFICATIONS_ENABLED;
const oldConfig = process.env.VSPACE_CONFIG;
const post = (path: string, body: unknown, auth = '') => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body) });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vspace-cli-accept-'));
  process.env.NOTIFICATIONS_ENABLED = 'false';
  process.env.VSPACE_CONFIG = join(dir, 'config.json');
  if (process.env.VSPACE_ACCEPTANCE_COPY) {
    const copy = join(dir, 'copy.sqlite');
    execFileSync('sqlite3', [`file:${process.env.VSPACE_ACCEPTANCE_COPY}?mode=ro`, `.backup ${copy}`]);
    db = core.createDb(`file:${copy}`);
  } else db = await createTestDb();
  app = createApp({ db, config, im });
  const login = await post('/auth/dev-login', { username: '命令测试用户' });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const user = await db.user.findFirstOrThrow({ where: { name: '命令测试用户' } });
  token = (await issueApiToken({ db, config, im }, { userId: user.id, kind: 'cli', clientName: '验收' })).accessToken;
  writeFileSync(process.env.VSPACE_CONFIG, JSON.stringify({ server: 'http://127.0.0.1:9999', token }));
  // CLI only runs its process entry point when invoked as a program.
  // @ts-expect-error CLI is a JavaScript executable without declarations.
  cli = await import('../../cli/bin/vspace.mjs');
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.$disconnect(); rmSync(dir, { recursive: true, force: true });
  if (oldEnv === undefined) delete process.env.NOTIFICATIONS_ENABLED; else process.env.NOTIFICATIONS_ENABLED = oldEnv;
  if (oldConfig === undefined) delete process.env.VSPACE_CONFIG; else process.env.VSPACE_CONFIG = oldConfig;
});

it('运行 npm bin 软链可以看到 CLI 帮助', () => {
  const executable = fileURLToPath(new URL('../../cli/bin/vspace.mjs', import.meta.url));
  const link = join(dir, 'vspace');
  symlinkSync(executable, link);
  expect(execFileSync(link, ['--help'], { encoding: 'utf8' })).toContain('用法：vspace');
});

it('CLI 通过进程内 fetch 完成主要命令并报告失败退出码', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('http://127.0.0.1:9999');
    return app.fetch(new Request(url, init));
  });
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`EXIT:${code}`); }) as typeof process.exit);
  const run = async (...args: string[]) => { output.mockClear(); await cli.main([...args, '--json']); return JSON.parse(String(output.mock.lastCall?.[0])); };
  try {
    const req = await run('req', 'add', '命令需求');
    expect((await db.requirement.findUniqueOrThrow({ where: { id: req.id } })).title).toBe('命令需求');
    expect((await run('reqs')).some((r: { id: string }) => r.id === req.id)).toBe(true);
    expect((await run('call', 'get_requirement', JSON.stringify({ id: req.id }))).id).toBe(req.id);
    expect((await run('call', 'update_requirement', JSON.stringify({ id: req.id, title: '命令更新' }))).title).toBe('命令更新');
    const task = await run('task', 'add', '命令任务', '--req', req.id);
    await run('status', 'task', task.id, 'done');
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('done');
    await run('comment', 'req', req.id, '命令评论');
    expect(await db.comment.count({ where: { nodeId: req.id, body: '命令评论' } })).toBe(1);
    writeFileSync(process.env.VSPACE_CONFIG!, JSON.stringify({ server: 'http://127.0.0.1:9999', token: 'vs_wrong' }));
    await expect(cli.main(['reqs'])).rejects.toThrow('EXIT:1');
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('登录已失效'));
    writeFileSync(process.env.VSPACE_CONFIG!, JSON.stringify({ server: 'http://127.0.0.1:9999', token }));
    await expect(cli.main(['call', 'create_task', '{'])).rejects.toThrow('EXIT:1');
    expect(errors).toHaveBeenCalledWith('参数需要是 JSON');
  } finally { fetchSpy.mockRestore(); output.mockRestore(); errors.mockRestore(); exit.mockRestore(); }
});

it('退出和过期的会话不能继续使用旧 cookie', async () => {
  const headers = { cookie };
  expect((await app.request('/api/me', { headers })).status).toBe(200);
  expect((await app.request('/auth/logout', { method: 'POST', headers })).status).toBe(200);
  expect((await app.request('/api/me', { headers })).status).toBe(401);
  const fresh = await post('/auth/dev-login', { username: '会话测试用户' });
  const expiredCookie = fresh.headers.get('set-cookie')!.split(';')[0]!;
  const raw = expiredCookie.slice(expiredCookie.indexOf('=') + 1);
  await db.session.update({ where: { id: hmac(config.sessionSecret, raw) }, data: { expiresAt: new Date(0) } });
  expect((await app.request('/api/me', { headers: { cookie: expiredCookie } })).status).toBe(401);
});

const invalid: Record<string, unknown> = {
  merge_topics: { sourceIds: ['missing'], targetId: 'missing' },
  create_idea: {}, update_idea: { id: 'missing', title: '标题' }, convert_idea: { id: 'missing', requirements: [{ title: '标题' }] },
  finish_requirements: { ids: ['missing'], openTasks: 'done' }, create_requirement: {}, update_requirement: { id: 'missing', title: '标题' },
  create_task: {}, update_task: { id: 'missing', title: '标题' }, change_member: { action: 'add', node: { type: 'task', id: 'missing' }, user: 'missing', duty: 'owner' },
  link: { a: { type: 'task', id: 'missing' }, b: { type: 'task', id: 'missing2' } },
  unlink: { a: { type: 'task', id: 'missing' }, b: { type: 'task', id: 'missing2' } },
  create_tag: {}, update_tag: { id: 'missing', name: '标题' }, merge_tags: { sourceId: 'missing', targetId: 'missing2' },
  add_comment: { node: { type: 'task', id: 'missing' }, body: '内容' }, edit_comment: { id: 'missing', body: '内容' }, retract_comment: { id: 'missing' }, resolve_comment: { id: 'missing', resolved: true },
};
async function businessSnapshot() {
  const tables = await db.$queryRawUnsafe<{ name: string }[]>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  const result: Record<string, unknown> = {};
  for (const { name } of tables) {
    result[name] = await db.$queryRawUnsafe(`SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY rowid`);
  }
  return JSON.stringify(result, (_, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
}
const mcp = (name: string, args: unknown, auth = token) => post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, auth);

it('从新建 Topic 到讨论回查和周报，MCP 与 CLI 能跟进同一条事项', async () => {
  const run = async (name: string, args: unknown) => {
    const res = await post('/api/tools/' + name, args, token);
    expect(res.status, name).toBe(200);
    return res.json();
  };
  const topic = await run('create_topic', { name: '需求交接场景' });
  const req = await run('create_requirement', { title: '用户通知设置', topicId: topic.id });
  const task = await run('create_task', { title: '确认通知文案', requirementId: req.id });
  const node = { type: 'task', id: task.id };
  const comment = await run('add_comment', { node, body: '评审同意采用按需通知' });
  await run('add_comment', { node, parentId: comment.id, body: '验收依据在需求讨论里' });
  const context = await (await mcp('get_requirement', { id: req.id, includeComments: true })).json();
  expect(context.result.structuredContent.result.comments).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: comment.id, replies: [expect.objectContaining({ body: '验收依据在需求讨论里' })] }),
  ]));
  expect(await db.nodeView.count({ where: { nodeId: req.id } })).toBe(0);
  const search = await run('search', { query: '按需通知', includeComments: true });
  expect(search.comments.map((c: { id: string }) => c.id)).toEqual([comment.id]);
  expect(await run('get_activity', { topicId: topic.id, includeReplies: true })).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ parentId: comment.id })]), hasMore: false,
  });
  expect(await run('preview_topic_merge', { id: topic.id })).toEqual({ requirements: 1, independentTasks: 0, childTasks: 1 });
  await run('update_task', { id: task.id, status: 'done' });
  await run('confirm_requirement_active', { id: req.id });
  expect(await run('list_cleanup_candidates', { topicId: topic.id })).toEqual([]);

  await run('retract_comment', { id: comment.id });
  const actor = await run('get_me', {});
  await db.comment.create({ data: {
    nodeType: 'task', nodeId: task.id, kind: 'user', authorId: actor.id, via: 'agent',
    clientName: 'history-intake', body: '内部来源提到按需通知', links: '[]',
  } });
  expect((await run('search', { query: '按需通知', includeComments: true })).comments).toEqual([]);
});

it('全部写工具拒绝匿名和非法输入且业务数据不变', async () => {
  const owner = await db.user.findFirstOrThrow({ where: { name: '命令测试用户' } });
  const other = await core.upsertUser(db, { imUserId: 'test_other_mcp', name: '另一测试用户' });
  const otherToken = (await issueApiToken({ db, config, im }, { userId: other.id, kind: 'cli', clientName: '验收' })).accessToken;
  const requirement = await core.createRequirement({ db, actor: { userId: owner.id, via: 'web', clientName: null } }, { title: '权限对象' });
  const task = await core.createTask({ db, actor: { userId: owner.id, via: 'web', clientName: null } }, { title: '日期对象', plannedStartDate: '2026-12-01', dueDate: '2026-12-10' });
  const comment = await core.addComment({ db, actor: { userId: owner.id, via: 'web', clientName: null } }, { node: { type: 'requirement', id: requirement.id }, body: '作者评论' });
  // Prewarm token usage metadata so snapshots also detect changes to auth tables.
  await db.apiToken.updateMany({ where: { tokenHash: { in: [sha256(token), sha256(otherToken)] } }, data: { lastUsedAt: new Date() } });
  const before = await businessSnapshot();
  for (const [name, args] of Object.entries(invalid)) {
    const anonymous = await mcp(name, args, '');
    expect(anonymous.status, name).toBe(401);
    const res = await mcp(name, args);
    expect(res.status, name).toBe(200);
    const body = await res.json() as { error?: unknown; result?: { isError?: boolean } };
    expect(!!body.error || body.result?.isError === true, name).toBe(true);
    expect(await businessSnapshot(), name).toBe(before);
    const tool = toolMap.get(name)!;
    for (const input of [{}, Object.fromEntries(Object.keys(tool.input.shape).map((key) => [key, 42]))]) {
      const rejected = await mcp(name, input);
      const result = await rejected.json() as { error?: unknown; result?: { isError?: boolean } };
      expect(!!result.error || result.result?.isError === true, `${name} ${JSON.stringify(input)}`).toBe(true);
      expect(await businessSnapshot(), name).toBe(before);
    }
  }
  for (const [name, args] of [['edit_comment', { id: comment.id, body: '越权编辑' }], ['retract_comment', { id: comment.id }]] as const) {
    const result = await (await mcp(name, args, otherToken)).json() as { error?: unknown; result?: { isError?: boolean } };
    expect(!!result.error || result.result?.isError === true, name).toBe(true);
    expect(await businessSnapshot(), name).toBe(before);
  }
  for (const args of [{ title: 42 }, { title: '日期', plannedStartDate: '2026-99-99' }, { title: '日期', plannedStartDate: '2026-12-10', dueDate: '2026-12-01' }]) {
    const body = await (await mcp('create_task', args)).json() as { error?: unknown; result?: { isError?: boolean } };
    expect(!!body.error || body.result?.isError === true).toBe(true);
    expect(await businessSnapshot()).toBe(before);
  }
  for (const [name, args] of [
    ['create_requirement', { title: '日期', plannedStartDate: '2026-02-30' }],
    ['create_requirement', { title: '日期', plannedStartDate: '2026-12-10', dueDate: '2026-12-01' }],
    ['update_requirement', { id: requirement.id, plannedStartDate: '2026-12-10', dueDate: '2026-12-01' }],
    ['update_task', { id: task.id, plannedStartDate: '2026-12-11' }],
  ] as const) {
    const result = await (await mcp(name, args)).json() as { error?: unknown; result?: { isError?: boolean } };
    expect(!!result.error || result.result?.isError === true, name).toBe(true);
    expect(await businessSnapshot(), name).toBe(before);
  }
});
