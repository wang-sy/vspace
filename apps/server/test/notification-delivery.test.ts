import { addComment, createRequirement, retractComment, updateRequirement, type Db } from '@vspace/core';
import { createTestDb, createTestUser } from '@vspace/core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter, type ImMessage } from '../src/im/adapter.ts';
import { FeishuAdapter } from '../src/im/feishu.ts';
import { processOutbox } from '../src/notify/worker.ts';

let db: Db;
const config = loadConfig({
  FEISHU_APP_ID: 'cli_current', FEISHU_APP_SECRET: 'fake', FEISHU_TENANT_KEY: 'tenant',
});
beforeAll(async () => { db = await createTestDb(); });
afterEach(async () => {
  await db.outbox.deleteMany();
  vi.unstubAllGlobals();
});
afterAll(async () => { await db.$disconnect(); });

class TestTransport extends NoopAdapter {
  override readonly name = 'test';
  calls: { to: string; key?: string }[] = [];
  failOnce = new Set<string>();
  async isInChat(_id: string) { return true; }
  async isInternalPrivateChat(_id: string) { return true; }

  override async sendDirect(to: string, _message: ImMessage, key?: string) {
    this.calls.push({ to, key });
    if (this.failOnce.delete(to)) throw new Error('transient test failure');
  }
  override async sendToChat(to: string, _message: ImMessage, key?: string) {
    this.calls.push({ to, key });
    if (this.failOnce.delete(to)) throw new Error('transient test failure');
  }
}

async function bind(userId: string, openId: string, appId = config.feishu!.appId) {
  await db.feishuIdentity.create({ data: { userId, openId, appId, tenantKey: config.feishu!.tenantKey } });
}

it('部分投递失败只重试对应收件人，等待身份时保留群投递并在绑定后恢复', async () => {
  const [writer, a, b, c] = await Promise.all([
    createTestUser(db, '撰写人'), createTestUser(db, '成员甲'), createTestUser(db, '成员乙'), createTestUser(db, '成员丙'),
  ]);
  await bind(a.actor.userId, 'ou_app_A');
  await bind(b.actor.userId, 'ou_app_B');
  await bind(c.actor.userId, 'ou_other_C', 'cli_other');
  await createRequirement(writer, {
    title: '可靠通知', chatId: 'oc_group',
    members: [a, b, c].map(ctx => ({ user: ctx.actor.userId, duty: 'owner' })),
  });
  const im = new TestTransport();
  im.failOnce.add('ou_app_B');
  const deps = { db, config, im };
  await processOutbox(deps);
  expect(im.calls.map(x => x.to).sort()).toEqual(['oc_group', 'ou_app_A', 'ou_app_B']);
  expect(await db.notificationDelivery.count({ where: { status: 'sent' } })).toBe(2);
  const waiting = await db.notificationDelivery.findFirstOrThrow({ where: { recipient: c.actor.userId } });
  expect(waiting).toMatchObject({ attempts: 0, status: 'pending', firstSendAt: null });
  expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  expect(await db.outbox.findFirst()).toMatchObject({ status: 'delivering' });

  await bind(c.actor.userId, 'ou_app_C');
  await db.notificationDelivery.updateMany({ where: { status: 'pending' }, data: { nextAttemptAt: new Date(0) } });
  await processOutbox(deps);
  expect(im.calls.map(x => x.to).sort()).toEqual(['oc_group', 'ou_app_A', 'ou_app_B', 'ou_app_B', 'ou_app_C']);
  expect(new Set(im.calls.filter(x => x.to === 'ou_app_B').map(x => x.key)).size).toBe(1);
  expect(im.calls.every(x => typeof x.key === 'string' && x.key.length === 36)).toBe(true);
  expect(await db.outbox.findFirst()).toMatchObject({ status: 'sent' });
});

it('Noop 保留积压，多 worker 竞争只投递一次，过期租约可恢复', async () => {
  const writer = await createTestUser(db, '租约撰写人');
  await createRequirement(writer, { title: '租约', chatId: 'oc_lease' });
  const im = new TestTransport();
  const deps = { db, config, im };
  expect(await processOutbox({ ...deps, im: new NoopAdapter() })).toBe(0);
  expect(await db.outbox.findFirst()).toMatchObject({ status: 'pending' });
  expect(await db.notificationDelivery.count()).toBe(0);
  await Promise.all([processOutbox(deps), processOutbox(deps)]);
  expect(im.calls).toHaveLength(1);
  const receipt = await db.notificationDelivery.findFirstOrThrow();
  // Simulate a process loss after the provider accepted the request, before our commit.
  await db.outbox.updateMany({ data: { status: 'delivering' } });
  await db.notificationDelivery.update({ where: { id: receipt.id }, data: {
    status: 'pending', leaseToken: 'expired-worker', nextAttemptAt: new Date(0),
  } });
  await processOutbox(deps);
  expect(im.calls).toEqual([{ to: 'oc_lease', key: receipt.id }, { to: 'oc_lease', key: receipt.id }]);
  await db.outbox.updateMany({ data: { status: 'delivering' } });
  await db.notificationDelivery.update({ where: { id: receipt.id }, data: {
    status: 'pending', leaseToken: 'old-worker', firstSendAt: new Date(0), nextAttemptAt: new Date(0),
  } });
  await processOutbox(deps);
  expect(im.calls).toHaveLength(2);
  expect(await db.notificationDelivery.findFirst()).toMatchObject({ status: 'uncertain' });
  expect(await db.outbox.findFirst()).toMatchObject({ status: 'failed' });
  await db.outbox.updateMany({ data: { status: 'delivering' } });
  await db.notificationDelivery.update({ where: { id: receipt.id }, data: {
    status: 'pending', firstSendAt: new Date(), sendingAppId: 'cli_previous', nextAttemptAt: new Date(0),
  } });
  await processOutbox(deps);
  expect(im.calls).toHaveLength(2);
  expect(await db.notificationDelivery.findFirst()).toMatchObject({ status: 'uncertain', lastError: expect.stringContaining('应用已切换') });
});

it('飞书请求将个人和群投递记录 ID 发为 uuid', async () => {
  const bodies: { receive_id: string; uuid: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/tenant_access_token/internal')) {
      return Response.json({ code: 0, tenant_access_token: 'fake', expire: 7200 });
    }
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ code: 0, data: {} });
  }));
  const im = new FeishuAdapter(config.feishu!);
  const message = { title: '通知', lines: ['变更'], link: null };
  await im.sendDirect('ou_target', message, 'direct-key');
  await im.sendToChat('oc_target', message, 'group-key');
  expect(bodies.map(b => [b.receive_id, b.uuid])).toEqual([['ou_target', 'direct-key'], ['oc_target', 'group-key']]);
});


it('首轮计划前换群和增添成员时，创建事件的消息不会进入新群或新成员私聊', async () => {
  const writer = await createTestUser(db, '早期发起人');
  const later = await createTestUser(db, '新增成员');
  await bind(later.actor.userId, 'ou_joined_later');
  const req = await createRequirement(writer, { title: '首轮前改群', chatId: 'oc_before' });
  const created = await db.comment.findFirstOrThrow({ where: { nodeId: req.id } });
  const legacy = await createRequirement(writer, { title: '升级前未绑定群的事项' });
  const legacyEvent = await db.comment.findFirstOrThrow({ where: { nodeId: legacy.id } });
  await db.outbox.updateMany({ where: { commentId: legacyEvent.id }, data: { audience: null } });
  await updateRequirement(writer, { id: req.id, chatId: 'oc_after', members: [{ user: later.actor.userId, duty: 'owner' }] });
  await updateRequirement(writer, { id: legacy.id, chatId: 'oc_transferred' });
  const im = new TestTransport();
  await processOutbox({ db, config, im });
  const original = await db.notificationDelivery.findMany({ where: { outbox: { commentId: created.id } } });
  expect(original.map(r => [r.recipient, r.status])).toEqual([['oc_before', 'skipped']]);
  expect(await db.notificationDelivery.count({ where: { outbox: { commentId: legacyEvent.id } } })).toBe(0);
  expect(im.calls.map(c => c.to)).toEqual(['ou_joined_later']); // 被直接新指派的单独事件
});

it('独立投递重试前复核解绑、成员退出、通知开关和评论撤回', async () => {
  const writer = await createTestUser(db, '延迟消息发起人');
  const left = await createTestUser(db, '退出成员');
  const mute = await createTestUser(db, '稍后关闭通知');
  const mentioned = await createTestUser(db, '评论被提及人');
  for (const [userId, openId] of [
    [left.actor.userId, 'ou_exited'], [mute.actor.userId, 'ou_muted'], [mentioned.actor.userId, 'ou_mentioned'],
  ] as const) await bind(userId, openId);
  const req = await createRequirement(writer, {
    title: '消息暂未投递', chatId: 'oc_detached',
    members: [left, mute].map(c => ({ user: c.actor.userId, duty: 'member' })),
  });
  const comment = await addComment(writer, {
    node: { type: 'requirement', id: req.id }, body: '等待处理', mentionIds: [mentioned.actor.userId],
  });
  const im = new TestTransport();
  im.failOnce = new Set(['ou_exited', 'ou_muted', 'oc_detached', 'ou_mentioned']);
  const deps = { db, config, im };
  await processOutbox(deps);
  expect(im.calls).toHaveLength(4);
  await updateRequirement(writer, {
    id: req.id, chatId: null, members: [{ user: mute.actor.userId, duty: 'member' }],
  });
  await db.user.update({ where: { id: mute.actor.userId }, data: { notifyEnabled: false } });
  await retractComment(writer, comment.id);
  await db.notificationDelivery.updateMany({ data: { nextAttemptAt: new Date(0) } });
  await processOutbox(deps);
  expect(im.calls).toHaveLength(4);
  expect(await db.notificationDelivery.count({ where: { status: 'skipped' } })).toBe(4);
});

it.each(['dedicated', 'pilot', 'native'])('%s 模式同样验证已钉住的租户和群成员', async mode => {
  const writer = await createTestUser(db, '按租户验证群' + mode);
  await createRequirement(writer, { title: '已转外部的群', chatId: 'oc_external' });
  await createRequirement(writer, { title: '机器人已退出', chatId: 'oc_left' });
  const im = new (class extends TestTransport {
    override async isInChat(id: string) { return id !== 'oc_left'; }
    override async isInternalPrivateChat(id: string) { return id !== 'oc_external'; }
  })();
  await processOutbox({ db, config: { ...config, dedicatedFeishuLogin: mode === 'dedicated', pilotFeishuLogin: mode === 'pilot' }, im });
  expect(im.calls).toEqual([]);
  expect(await db.notificationDelivery.count({ where: { status: 'skipped', firstSendAt: null } })).toBe(2);
});
