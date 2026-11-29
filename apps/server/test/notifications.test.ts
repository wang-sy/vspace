import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase, Service, type Database } from '../../../packages/core/src/index.js';
import {
  FeishuIMAdapter,
  OutboxWorker,
  recipients,
  type IMAdapter,
  type IMMessage,
} from '../src/notifications.js';
let db: Database;
beforeEach(async () => {
  db = await openDatabase('sqlite', ':memory:');
  await db.schema.create();
  for (const id of ['a', 'b', 'c', 'd'])
    await db.client.user.create({ data: { id, imId: 'ou_' + id, name: id } });
});
afterEach(async () => db.close());
const actor = { id: 'a', source: 'web' };
it('计算指派、验收、阻塞、参与人、回复、@ 和决策群通知并去重', async () => {
  const svc = new Service(db);
  const topic = await svc.create('topic', { title: 'T', ownerId: 'd', chatId: 'group' }, actor);
  const req = await svc.create(
    'requirement',
    { title: 'R', topicId: topic.id, ownerId: 'b', participantIds: ['c'] },
    actor,
  );
  const task = await svc.create(
    'task',
    { title: 'T', requirementId: req.id, assigneeId: 'c', reviewerId: 'b' },
    actor,
  );
  await svc.update('task', task.id, { status: '待验收' }, actor);
  await svc.update('task', task.id, { blocked: true, blockedReason: 'wait' }, actor);
  const root = await svc.addComment(
    { node: { kind: 'task', id: task.id }, content: 'hello', mentions: ['b', 'c', 'a'] },
    actor,
  );
  await svc.addComment(
    { node: { kind: 'task', id: task.id }, content: 'reply', parentId: root.id },
    { id: 'b', source: 'web' },
  );
  const reply = await svc.addComment(
    {
      node: { kind: 'task', id: task.id },
      content: 'decision',
      parentId: root.id,
      decision: true,
      mentions: ['a', 'b', 'c'],
    },
    { id: 'c', source: 'web' },
  );
  const n = (await db.client.node.findUnique({ where: { id: task.id } }))!;
  expect(
    (
      await recipients(db, (await db.client.comment.findUnique({ where: { id: root.id } }))!, n)
    ).openIds.sort(),
  ).toEqual(['ou_b', 'ou_c']);
  const target = await recipients(
    db,
    (await db.client.comment.findUnique({ where: { id: reply.id } }))!,
    n,
  );
  expect(target.openIds.sort()).toEqual(['ou_a', 'ou_b']);
  expect(target.chats).toEqual(['group']);
  const changes = await db.client.comment.findMany({ where: { nodeId: task.id, system: true } });
  const get = (field: string, value: unknown) =>
    changes.find((c) => {
      const p = c.payload as any;
      return p?.field === field && p.newValue === value;
    })!;
  expect((await recipients(db, get('status', '待验收'), n)).openIds).toEqual(['ou_b']);
  expect((await recipients(db, get('blocked', true), n)).openIds.sort()).toEqual(['ou_b', 'ou_c']);
  expect((await recipients(db, get('assigneeId', 'c'), n)).openIds).toEqual(['ou_c']);
  const rc = await db.client.comment.findMany({ where: { nodeId: req.id, system: true } });
  const p = rc.find((c) => (c.payload as any)?.field === 'participantIds')!;
  expect(
    (await recipients(db, p, (await db.client.node.findUnique({ where: { id: req.id } }))!))
      .openIds,
  ).toEqual(['ou_c']);
});
it('失败退避并保留已成功的目标，重试使用稳定幂等键', async () => {
  const svc = new Service(db);
  const req = await svc.create(
    'requirement',
    { title: 'R', ownerId: 'b', participantIds: ['c'], chatId: 'chat' },
    actor,
  );
  await db.client.outbox.deleteMany();
  await svc.addComment(
    { node: { kind: 'requirement', id: req.id }, content: '决定', decision: true },
    actor,
  );
  const seen: string[] = [];
  let fail = true;
  const fake: IMAdapter = {
    async sendDirect(id, m) {
      seen.push(id + ':' + m.idempotencyKey);
      if (id === 'ou_c' && fail) {
        fail = false;
        throw Error('fail');
      }
    },
    async sendToChat(id, m) {
      seen.push(id + ':' + m.idempotencyKey);
    },
  };
  const worker = new OutboxWorker(db, fake, 'https://example.com');
  await worker.poll();
  const row = (await db.client.outbox.findFirst())!;
  expect(row.attempts).toBe(1);
  expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
  await db.client.outbox.update({ where: { id: row.id }, data: { nextAttemptAt: new Date(0) } });
  await worker.poll();
  expect((await db.client.outbox.findUnique({ where: { id: row.id } }))!.deliveredAt).toBeTruthy();
  expect(seen.filter((x) => x.startsWith('ou_b:'))).toHaveLength(1);
  const retried = seen.filter((x) => x.startsWith('ou_c:'));
  expect(retried).toHaveLength(2);
  expect(retried[0]).toBe(retried[1]);
  expect(seen.filter((x) => x.startsWith('chat:'))).toHaveLength(1);
  await worker.poll();
  expect(seen).toHaveLength(4);
});
it('飞书 token 缓存和卡片使用 open_id、chat_id 及稳定 uuid', async () => {
  const calls: { url: string; body: any }[] = [];
  const mock = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response(
      JSON.stringify(
        url.includes('tenant_access_token')
          ? { code: 0, tenant_access_token: 'test', expire: 7200 }
          : { code: 0 },
      ),
      { status: 200 },
    );
  };
  const im = new FeishuIMAdapter('id', 'secret', mock as typeof fetch);
  const msg: IMMessage = {
    title: '标题',
    content: '内容',
    url: 'https://example.com/task/1',
    idempotencyKey: 'key',
  };
  await im.sendDirect('ou_x', msg);
  await im.sendToChat('oc_x', msg);
  expect(calls).toHaveLength(3);
  expect(calls[1]!.url).toContain('open_id');
  expect(calls[2]!.url).toContain('chat_id');
  expect(calls[1]!.body.uuid).toBe('key');
  expect(calls[1]!.body.content).toContain(msg.url);
});
it('respects the recipient personal notification setting', async () => {
  await db.client.user.update({ where: { id: 'b' }, data: { notificationsEnabled: false } });
  const svc = new Service(db);
  const node = await svc.create('requirement', { title: 'R', ownerId: 'b' }, actor);
  const comment = await svc.addComment(
    { node: { kind: 'requirement', id: node.id }, content: 'update', mentions: ['b'] },
    actor,
  );
  const stored = await db.client.comment.findUniqueOrThrow({ where: { id: comment.id } });
  const storedNode = await db.client.node.findUniqueOrThrow({ where: { id: node.id } });
  expect((await recipients(db, stored, storedNode)).openIds).toEqual([]);
});
