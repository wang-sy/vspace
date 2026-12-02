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
