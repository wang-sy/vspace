import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'vspace-cli-flags-'));
const executable = fileURLToPath(new URL('../bin/vspace.mjs', import.meta.url));
const requests: { url: string; input: Record<string, unknown> }[] = [];
const catalog = [{ name: 'search', description: '搜索', inputSchema: { type: 'object', required: ['query'] }, example: { query: '登录' } }];
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  requests.push({ url: req.url!, input });
  const responses: Record<string, unknown> = {
    '/api/me': { id: 'user1', name: '测试用户' },
    '/api/tools': catalog,
    '/api/tools/list_requirements': input.withPageInfo ? { items: [], hasMore: true, nextOffset: 2 } : [],
    '/api/tools/update_requirement': { title: '发布', status: input.status, warning: '保留 1 个未完成任务' },
    '/api/tools/get_task': { id: input.id, title: '修复登录', description: '既有任务', status: 'todo' },
    '/api/tools/list_comments': [{ id: 'c2', body: '复验步骤', replies: [{ id: 'c3', body: '好' }] }],
    '/api/tools/get_activity': {
      items: [{ id: 'c2', node: { id: 't1', title: '修复登录' }, body: '复验步骤', createdAt: '2026-05-07T12:00:00Z', author: { name: '验收人' } }],
      offset: input.offset ?? 0, limit: input.limit ?? 1, hasMore: true, nextOffset: Number(input.offset ?? 0) + 1,
    },
    '/api/tools/list_my_items': { toReview: [], doingTasks: [], ownedRequirements: [], blocked: { tasks: [], requirements: [] },
      ideas: [{ title: '改进登录提示', id: 'i1' }], mentions: [{ id: 'c1', node: { title: '应用登录' }, author: { name: '小王' }, body: '准备验收' }] },
  };
  if (req.url === '/api/tools/missing') {
    res.writeHead(404);
    res.end(JSON.stringify({ error: { code: 'not_found', message: '没有这个工具' } }));
  } else {
    res.end(JSON.stringify(responses[req.url!] ?? input));
  }
});
beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ server: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, token: 'fixture' }));
});
afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});
async function run(args: string[], stdin = '') {
  const child = spawn(process.execPath, [executable, ...args], { env: { ...process.env, VSPACE_CONFIG: join(dir, 'config.json') } });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', s => { out += s; });
  child.stderr.setEncoding('utf8').on('data', s => { err += s; });
  child.stdin.end(stdin);
  const [code] = await once(child, 'close');
  return { code, out, err };
}

it('rejects misplaced flags and extra arguments before issuing a request', async () => {
  const count = requests.length;
  for (const args of [['reqs', '--due', 'tomorrow'], ['whoami', 'user2'], ['idea', 'add', 'x', '--priority', 'P1'],
    ['reqs', '--topic', 'one', '--topic', 'two'], ['status', 'task', 'task1', 'done', '--open-tasks', 'done']]) {
    const result = await run([...args, '--json']);
    expect(result.code).toBe(1);
    expect(result.out).toBe('');
    expect(JSON.parse(result.err).error.code).toBe('invalid_arguments');
  }
  expect(requests.length).toBe(count);
});

it('forwards list filters and pagination while retaining legacy JSON arrays', async () => {
  const args = ['reqs', '--priority', 'P1', '--priority', 'P3', '--topic', '登录', '--mine', '--all', '--limit', '1', '--offset', '1'];
  expect(JSON.parse((await run([...args, '--json'])).out)).toEqual([]);
  expect(requests.at(-1)?.input).toEqual({ priority: ['P1', 'P3'], topicId: '登录', ownerId: 'user1', includeClosed: true, limit: 1, offset: 1 });
  expect((await run(args)).out).toContain('--offset 2');
  expect(JSON.parse((await run([...args, '--json', '--page-info'])).out).nextOffset).toBe(2);
});

it('handles tool discovery, stdin, file arguments and machine-readable errors', async () => {
  const description = await run(['describe', 'search']);
  expect(description.out).toContain('"required"');
  expect(description.out).toContain('vspace call search');
  expect(JSON.parse((await run(['tools', 'describe', 'search', '--json'])).out)).toEqual(catalog[0]);
  const input = { query: '单引号与 空格' };
  const file = join(dir, 'input file.json');
  writeFileSync(file, JSON.stringify(input));
  expect(JSON.parse((await run(['call', 'search', '@' + file])).out)).toEqual(input);
  expect(JSON.parse((await run(['call', 'search', '-'], JSON.stringify(input))).out)).toEqual(input);
  const result = await run(['call', 'missing', '--json']);
  expect(result.code).toBe(1);
  expect(result.out).toBe('');
  expect(JSON.parse(result.err)).toEqual({ error: { code: 'not_found', status: 404, message: '没有这个工具' } });
});

it('keeps board and timeline defaults explicit and shows close warnings and mentions', async () => {
  expect(JSON.parse((await run(['board', '--json'])).out)).toEqual({ includeTasks: false });
  expect(JSON.parse((await run(['timeline', '--include-tasks', '--include-closed', '--json'])).out)).toEqual({ includeTasks: true, dateMode: 'gantt', includeClosed: true });
  expect((await run(['status', 'req', 'r1', 'done', '--open-tasks', 'keep', '--reason', '已验收'])).out).toContain('保留 1 个未完成任务');
  expect(requests.at(-1)?.input).toMatchObject({ status: 'done', openTasks: 'keep', reason: '已验收' });
  const mine = await run(['mine']);
  expect(mine.out).toContain('改进登录提示');
  expect(mine.out).toContain('准备验收');
});

it('shows common workflows first and keeps every command discoverable without making a request', async () => {
  const count = requests.length;
  const overview = await run(['--help']);
  expect(overview.out).toContain('vspace help all');
  expect(overview.out).toContain('mine');
  expect(overview.out).not.toContain('topic archive');
  expect((await run(['help', 'all'])).out).toMatch(/topic archive[\s\S]*call/);
  expect((await run(['block', '--help'])).out).toContain('--reason');
  expect((await run(['activity', '--help'])).out).toContain('--include-replies');
  expect(requests.length).toBe(count);
});

it('adds threaded discussion to task details on request without marking it read', async () => {
  const start = requests.length;
  const detail = await run(['show', 'task', 't1', '--include-comments', '--json']);
  expect(detail.code).toBe(0);
  expect(JSON.parse(detail.out)).toMatchObject({ id: 't1', title: '修复登录', description: '既有任务', status: 'todo',
    comments: [{ id: 'c2', replies: [{ id: 'c3' }] }] });
  expect(requests.slice(start).map(r => r.url).sort()).toEqual(['/api/tools/get_task', '/api/tools/list_comments']);
  expect(requests.slice(start).find(r => r.url.endsWith('list_comments'))?.input).toEqual({ node: { type: 'task', id: 't1' }, markRead: false });
  expect(JSON.parse((await run(['show', 'task', 't1', '--json'])).out)).not.toHaveProperty('comments');
  expect(requests.at(-1)).toEqual({ url: '/api/tools/get_task', input: { id: 't1' } });
});

it('reads same-site handoff links through the logged-in CLI and preserves unread state', async () => {
  const version = await run(['--version']);
  expect(version.code).toBe(0);
  expect(version.out.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  for (const [route, type] of [['topics', 'topic'], ['requirements', 'requirement'], ['tasks', 'task'], ['ideas', 'idea']]) {
    const start = requests.length;
    const result = await run(['show', origin + '/' + route + '/%E8%AF%95%E7%82%B9?handoff=agent#discussion', '--include-comments', '--json']);
    expect(result.code, result.err).toBe(0);
    const detail = { url: '/api/tools/get_' + type, input: type === 'requirement' ? { id: '试点', includeComments: true } : { id: '试点' } };
    const calls = requests.slice(start);
    expect(calls).toContainEqual(detail);
    if (type === 'requirement') expect(calls).toHaveLength(1);
    else {
      expect(calls).toHaveLength(2);
      expect(calls).toContainEqual({ url: '/api/tools/list_comments', input: { node: { type, id: '试点' }, markRead: false } });
    }
  }
  const basic = await run(['show', origin + '/tasks/t1', '--json']);
  expect(JSON.parse(basic.out)).not.toHaveProperty('comments');
  expect(requests.at(-1)).toEqual({ url: '/api/tools/get_task', input: { id: 't1' } });
});

it('rejects foreign origins, credentials, malformed or non-detail routes and prototype names before issuing requests', async () => {
  const start = requests.length;
  const port = (server.address() as AddressInfo).port;
  const origin = 'http://127.0.0.1:' + port;
  const links = ['https://example.test/tasks/t1', 'https://127.0.0.1:' + port + '/tasks/t1', 'http://user@127.0.0.1:' + port + '/tasks/t1',
    '../tasks/t1', '/tasks/t1', origin + '/tasks', origin + '/tasks/t1/extra', origin + '/constructor/t1', origin + '/__proto__/t1',
    origin + '/api/../tasks/t1', origin + '/tasks/%2E%2E', origin + '/tasks/%2Fhidden', origin + '/tasks/%5Cfoo', origin + '/tasks/%00', origin + '/tasks/%ZZ'];
  for (const link of links) {
    const result = await run(['show', link, '--json']);
    expect(result.code, link).toBe(1);
    expect(JSON.parse(result.err).error.code).toBe('invalid_arguments');
  }
  for (const type of ['constructor', '__proto__', 'toString']) {
    expect((await run(['show', type, 'id', '--json'])).code).toBe(1);
  }
  expect(requests.length).toBe(start);
});

it('sets and clears blocking independently of status and rejects a missing reason before writing', async () => {
  const count = requests.length;
  for (const args of [['block', 'task', 't1'], ['block', 'task', 't1', '--reason', '  '], ['block', 'idea', 'i1', '--reason', '未确认']]) {
    const failure = await run([...args, '--json']);
    expect(failure.code).toBe(1);
    expect(JSON.parse(failure.err).error.code).toBe('invalid_arguments');
  }
  expect(requests.length).toBe(count);
  expect((await run(['block', 'task', 't1', '--reason', '等测试环境', '--json'])).code).toBe(0);
  expect(requests.at(-1)).toEqual({ url: '/api/tools/update_task', input: { id: 't1', blocked: true, blockedReason: '等测试环境' } });
  expect((await run(['unblock', 'req', 'r1', '--json'])).code).toBe(0);
  expect(requests.at(-1)).toEqual({ url: '/api/tools/update_requirement', input: { id: 'r1', blocked: false } });
});

it('reads paginated activity with its scope, date window and replies', async () => {
  const args = ['activity', '--topic', 'topic1', '--from', '2026-05-01', '--to', '2026-05-07', '--include-replies', '--limit', '1', '--offset', '2'];
  const result = await run([...args, '--json']);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ offset: 2, limit: 1, hasMore: true, nextOffset: 3, items: [{ id: 'c2' }] });
  expect(requests.at(-1)).toEqual({ url: '/api/tools/get_activity', input: {
    topicId: 'topic1', from: '2026-05-01', to: '2026-05-07', includeReplies: true, limit: 1, offset: 2,
  } });
  const readable = await run(args);
  expect(readable.out).toContain('修复登录');
  expect(readable.out).toContain('复验步骤');
  expect(readable.out).toContain('--offset 3');
  expect((await run(['activity', '--limit', '201', '--json'])).code).toBe(1);
});
