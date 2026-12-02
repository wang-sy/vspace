import { Ajv, type AnySchema } from 'ajv';
import { createTestDb, createTestUser } from '@vspace/core/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { issueApiToken } from '../src/auth/session.ts';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter } from '../src/im/adapter.ts';
import type { Deps } from '../src/http.ts';
import { toolMap } from '../src/tools.ts';

let deps: Deps;
const validator = new Ajv({ strict: false, formats: { uri: (value: string) => URL.canParse(value) } });
type CatalogItem = {
  name: string;
  inputSchema: { properties: Record<string, unknown> };
  outputSchema: AnySchema;
  annotations: { readOnlyHint: boolean };
  example: Record<string, unknown>;
};
let app: ReturnType<typeof createApp>;
let authorization: string;

beforeAll(async () => {
  const db = await createTestDb();
  const owner = await createTestUser(db, '工具协议测试');
  deps = { db, config: loadConfig({}), im: new NoopAdapter() };
  const token = await issueApiToken(deps, { userId: owner.actor.userId, kind: 'cli', clientName: '测试客户端' });
  authorization = 'Bearer ' + token.accessToken;
  app = createApp(deps);
});

afterAll(async () => {
  await deps?.db.$disconnect();
});

const post = (name: string, args: unknown) => app.request('/api/tools/' + name, {
  method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(args),
});
const call = async (name: string, args: Record<string, unknown>) => {
  const response = await post(name, args);
  expect(response.status, name).toBe(200);
  return response.json();
};

it('CLI 可以发现真实参数、读写提示和可解析的示例，错误含稳定的代码', async () => {
  const empty = await app.request('/api/tools/list_topics', { method: 'POST', headers: { authorization } });
  expect(await empty.json()).toEqual([]);
  const broken = await app.request('/api/tools/list_topics', { method: 'POST', headers: { authorization }, body: '{' });
  expect(broken.status).toBe(400);
  const catalog = await (await app.request('/api/tools', { headers: { authorization } })).json() as CatalogItem[];
  expect(catalog.map(t => t.name)).toEqual([...toolMap.keys()]);
  for (const item of catalog) {
    expect(toolMap.get(item.name)!.input.safeParse(item.example).success, item.name).toBe(true);
    expect(validator.compile(item.inputSchema)(item.example), item.name).toBe(true);
  }
  expect(catalog.find(t => t.name === 'create_task')?.inputSchema.properties).toHaveProperty('idempotencyKey');
  expect(catalog.find(t => t.name === 'search')?.annotations.readOnlyHint).toBe(true);
  expect(catalog.find(t => t.name === 'list_comments')?.annotations.readOnlyHint).toBe(false);
  const missing = await post('get_task', { id: 'absent' });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ error: { code: 'not_found' } });
});

it('CLI 接口拒绝未知参数，包含数组内嵌套对象', async () => {
  const fixtures = [
    { name: 'update_task', args: { id: 'fixture', statuz: 'done' }, field: 'statuz' },
    { name: 'create_task', args: { title: '未写入', members: [{ user: '测试', duty: 'owner', rol: '后端' }] }, field: 'members.0.rol' },
  ];
  for (const { name, args, field } of fixtures) {
    const res = await post(name, args);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'invalid', message: expect.stringContaining(field) } });
  }
  expect(await deps.db.task.count()).toBe(0);
});

it('相同键的并发 CLI 写入去重；不同参数冲突，失败的写入不会占用键', async () => {
  const input = { title: '补充任务', idempotencyKey: 'task-one' };
  const [task, retry] = await Promise.all([call('create_task', input), call('create_task', input)]);
  expect(retry.id).toBe(task.id);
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
    expect(second.id).toBe(item.id);
    ids.set(name, item.id);
  }
  const body = { node: { type: 'requirement', id: ids.get('create_requirement')! }, body: '已完成首轮联调', idempotencyKey: 'comment-one' };
  const first = await (await post('add_comment', body)).json();
  expect((await call('add_comment', body)).id).toBe(first.id);
  const convert = { id: ids.get('create_idea')!, requirements: [{ title: '转出的需求' }], idempotencyKey: 'convert-once' };
  expect((await post('convert_idea', convert)).status).toBe(200);
  await call('convert_idea', convert);
  expect(await deps.db.requirement.count({ where: { title: '转出的需求' } })).toBe(1);
});

it('实际分页、讨论搜索、时间线与汇总结果符合 CLI 目录公开的 JSON Schema', async () => {
  const response = await app.request('/api/tools', { headers: { authorization } });
  const catalog = await response.json() as CatalogItem[];
  const checked = async (name: string, input: Record<string, unknown>) => {
    const result = await call(name, input);
    const schema = catalog.find(t => t.name === name)!.outputSchema;
    const validate = validator.compile(schema);
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
    return result;
  };
  for (const name of ['list_requirements', 'list_tasks', 'list_ideas']) {
    expect(Array.isArray(await checked(name, {}))).toBe(true);
    expect(await checked(name, { withPageInfo: true, limit: 1 }))
      .toMatchObject({ items: expect.any(Array), offset: 0, hasMore: expect.any(Boolean) });
  }
  expect(await checked('timeline', { includeTasks: true })).toMatchObject({ tasks: expect.any(Array), requirements: expect.any(Array) });
  expect(await checked('board_summary', {})).toMatchObject({ byNodeType: { task: { total: expect.any(Number) }, requirement: { total: expect.any(Number) } } });
  expect(await checked('get_activity', {})).toMatchObject({ items: expect.any(Array) });
  expect(await checked('search', { query: '协议', includeComments: true })).toMatchObject({ requirements: expect.any(Array), comments: expect.any(Array) });
});
