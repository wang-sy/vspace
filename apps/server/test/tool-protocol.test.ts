import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestDb, createTestUser } from '@vspace/core/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { issueApiToken } from '../src/auth/session.ts';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter } from '../src/im/adapter.ts';
import type { Deps } from '../src/http.ts';
import { toolMap } from '../src/tools.ts';

let deps: Deps;
let client: Client;
let app: ReturnType<typeof createApp>;
let authorization: string;

beforeAll(async () => {
  const db = await createTestDb();
  const owner = await createTestUser(db, '工具协议测试');
  deps = { db, config: loadConfig({}), im: new NoopAdapter() };
  const token = await issueApiToken(deps, { userId: owner.actor.userId, kind: 'mcp', clientName: '测试客户端' });
  authorization = 'Bearer ' + token.accessToken;
  app = createApp(deps);
  client = new Client({ name: '协议测试', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: async (url, init) => app.fetch(new Request(url, init)),
    requestInit: { headers: { authorization } },
  });
  await client.connect(transport);
});

afterAll(async () => {
  await client?.close();
  await deps?.db.$disconnect();
});

const post = (name: string, args: unknown) => app.request('/api/tools/' + name, {
  method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(args),
});
const call = async (name: string, args: Record<string, unknown>) =>
  CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));

it('MCP 和 CLI 可以发现真实参数、读写提示和可解析的示例，成功与错误有结构化结果', async () => {
  const empty = await app.request('/api/tools/list_topics', { method: 'POST', headers: { authorization } });
  expect(await empty.json()).toEqual([]);
  const broken = await app.request('/api/tools/list_topics', { method: 'POST', headers: { authorization }, body: '{' });
  expect(broken.status).toBe(400);
  const listed = await client.listTools();
  const catalog = await (await app.request('/api/tools', { headers: { authorization } })).json();
  expect(listed.tools.map(x => x.name)).toEqual(catalog.map((t: {name: string}) => t.name));
  for (const item of catalog) {
    expect(toolMap.get(item.name)!.input.safeParse(item.example).success, item.name).toBe(true);
    expect(listed.tools.find(t => t.name === item.name)?.inputSchema).toEqual(item.inputSchema);
  }
  expect(listed.tools.find(t => t.name === 'create_task')?.inputSchema.properties).toHaveProperty('idempotencyKey');
  expect(listed.tools.find(t => t.name === 'search')?.annotations?.readOnlyHint).toBe(true);
  expect(listed.tools.find(t => t.name === 'list_comments')?.annotations?.readOnlyHint).toBe(false);
  const success = await call('list_topics', {});
  expect(success.structuredContent).toEqual({ result: [] });
  expect(success.content).toEqual([{ type: 'text', text: '[]' }]);
  const missing = await call('get_task', { id: 'absent' });
  expect(missing).toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
});

it('通过两种协议拒绝未知参数，包含数组内嵌套对象', async () => {
  const fixtures = [
    { name: 'update_task', args: { id: 'fixture', statuz: 'done' }, field: 'statuz' },
    { name: 'create_task', args: { title: '未写入', members: [{ user: '测试', duty: 'owner', rol: '后端' }] }, field: 'members.0.rol' },
  ];
  for (const { name, args, field } of fixtures) {
    const result = await call(name, args);
    expect(result).toMatchObject({ isError: true, structuredContent: { error: { code: 'invalid', message: expect.stringContaining(field) } } });
    const res = await post(name, args);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(result.structuredContent);
  }
  expect(await deps.db.task.count()).toBe(0);
});

it('相同键的并发写入跨 MCP、HTTP 去重；不同参数冲突，失败的写入不会占用键', async () => {
  const input = { title: '补充任务', idempotencyKey: 'task-one' };
  const [mcp, http] = await Promise.all([call('create_task', input), post('create_task', input)]);
  expect(http.status).toBe(200);
  const task = await http.json();
  expect(mcp.structuredContent).toMatchObject({ result: { id: task.id } });
  expect(await deps.db.task.count({ where: { title: input.title } })).toBe(1);
  expect(await deps.db.comment.count({ where: { nodeId: task.id, kind: 'system' } })).toBe(1);
  const conflict = await post('create_task', { ...input, title: '其他工作' });
  expect(conflict.status).toBe(409);
  const bad = await post('create_task', { ...input, idempotencyKey: 'after-failure', requirementId: 'absent' });
  expect(bad.status).toBe(404);
  const recovered = await post('create_task', { title: '修正后', idempotencyKey: 'after-failure' });
  expect(recovered.status).toBe(200);
});

it('想法转换、评论和其他创建操作重复提交只产生一份业务记录', async () => {
  const cases: [string, Record<string, unknown>][] = [
    ['create_topic', { name: '协议 Topic' }], ['create_tag', { name: '协议标签' }],
    ['create_requirement', { title: '协议需求' }], ['create_idea', { title: '协议想法' }],
  ];
  const ids = new Map<string, string>();
  for (const [name, args] of cases) {
    const input = { ...args, idempotencyKey: 'reuse-per-tool' };
    const first = await post(name, input);
    expect(first.status).toBe(200);
    const item = await first.json();
    const second = await call(name, input);
    expect(second.structuredContent).toMatchObject({ result: { id: item.id } });
    ids.set(name, item.id);
  }
  const body = { node: { type: 'requirement', id: ids.get('create_requirement')! }, body: '已完成首轮联调', idempotencyKey: 'comment-one' };
  const first = await (await post('add_comment', body)).json();
  expect((await call('add_comment', body)).structuredContent).toMatchObject({ result: { id: first.id } });
  const convert = { id: ids.get('create_idea')!, requirements: [{ title: '转出的需求' }], idempotencyKey: 'convert-once' };
  expect((await post('convert_idea', convert)).status).toBe(200);
  expect((await call('convert_idea', convert)).isError).not.toBe(true);
  expect(await deps.db.requirement.count({ where: { title: '转出的需求' } })).toBe(1);
});

it('SDK 能按发布的 schema 消费分页、讨论搜索、时间线和汇总结果', async () => {
  // Client.callTool validates structuredContent against the schema learned during tools/list.
  await client.listTools();
  for (const name of ['list_requirements', 'list_tasks', 'list_ideas']) {
    const array = await call(name, {});
    expect(Array.isArray(array.structuredContent?.result)).toBe(true);
    const page = await call(name, { withPageInfo: true, limit: 1 });
    expect(page.structuredContent?.result).toMatchObject({ items: expect.any(Array), offset: 0, hasMore: expect.any(Boolean) });
  }
  expect((await call('timeline', { includeTasks: true })).structuredContent?.result)
    .toMatchObject({ tasks: expect.any(Array), requirements: expect.any(Array) });
  expect((await call('board_summary', {})).structuredContent?.result)
    .toMatchObject({ byNodeType: { task: { total: expect.any(Number) }, requirement: { total: expect.any(Number) } } });
  expect((await call('get_activity', {})).structuredContent?.result).toMatchObject({ items: expect.any(Array) });
  expect((await call('search', { query: '协议', includeComments: true })).structuredContent?.result)
    .toMatchObject({ requirements: expect.any(Array), comments: expect.any(Array) });
});
