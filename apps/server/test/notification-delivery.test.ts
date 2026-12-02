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

it('私聊和群卡可以打开原事项并在会话内复制链接，旧指令不会进入消息', async () => {
  const requests: { to: string; receive_id: string; uuid: string; msg_type: string; content: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/tenant_access_token/internal')) {
      return Response.json({ code: 0, tenant_access_token: 'fake', expire: 7200 });
    }
    requests.push({ to: new URL(url).searchParams.get('receive_id_type'), ...JSON.parse(String(init.body)) });
    return Response.json({ code: 0, data: {} });
  }));
  const im = new FeishuAdapter(config.feishu!);
  const link = { text: '打开需求', url: 'https://vspace.example/requirements/r1' };
  const agentLink = { text: '给 Agent 的需求链接', url: link.url + '?handoff=agent' };
  const agentPrompt = '请用 VSpace CLI 读取这个需求及关联任务，概括进展和下一步。' + link.url;
  const message = { title: '需求已完成', lines: ['正文里有 [说明](https://example.org) 和 <at id=all>', '第二行'], link, agentLink, agentPrompt };
  await im.sendDirect('ou_target', message, 'direct-key');
  await im.sendToChat('oc_target', message, 'group-key');
  await im.sendToChat('oc_target', { title: '旧队列', lines: [], link }, 'old-key');
  await im.sendDirect('ou_target', { ...message, link: null, agentLink: undefined }, 'plain-key');

  expect(requests.map(r => [r.to, r.receive_id, r.uuid, r.msg_type])).toEqual([
    ['open_id', 'ou_target', 'direct-key', 'interactive'],
    ['chat_id', 'oc_target', 'group-key', 'interactive'],
    ['chat_id', 'oc_target', 'old-key', 'interactive'],
    ['open_id', 'ou_target', 'plain-key', 'post'],
  ]);
  const primary = { tag: 'button', type: 'primary', text: { tag: 'plain_text', content: link.text }, url: link.url };
  const card = {
    config: { update_multi: true },
    header: { title: { tag: 'plain_text', content: message.title } },
    elements: [
      { tag: 'div', text: { tag: 'plain_text', content: message.lines.join('\n') } },
      { tag: 'action', layout: 'flow', actions: [primary] },
      { tag: 'markdown', content: `[给 Agent 的需求链接](${agentLink.url}) · 右键复制链接` },
    ],
  };
  expect(JSON.parse(requests[0]!.content)).toEqual(card);
  expect(JSON.parse(requests[1]!.content)).toEqual(card);
  expect(JSON.parse(requests[2]!.content).elements).toEqual([{ tag: 'action', layout: 'flow', actions: [primary] }]);
  expect(JSON.parse(requests[3]!.content)).toEqual({ zh_cn: {
    title: message.title, content: message.lines.map(text => [{ tag: 'text', text }]),
  } });
});

it('只为飞书实际返回 message_id 的成功发送记录投递 UUID 和消息 ID', async () => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  const uuid = '241f78b1-f14b-44cc-ac2b-6bc79590ef95';
  const message = { title: '内部事项', lines: ['私密正文'], link: null };
  try {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 0, tenant_access_token: 'fake', expire: 7200 }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { message_id: 'om_receipt' } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: {} }))
      .mockResolvedValueOnce(Response.json({ code: 100, msg: '发送失败' })));
    const im = new FeishuAdapter(config.feishu!);
    await im.sendToChat('oc_target', message, uuid);
    await im.sendDirect('ou_target', message, 'another-receipt');
    await expect(im.sendToChat('oc_target', message, 'failed-receipt')).rejects.toThrow('发送失败');
    expect(log.mock.calls).toEqual([[JSON.stringify({ deliveryId: uuid, messageId: 'om_receipt' })]]);
  } finally {
    log.mockRestore();
  }
});

it('旧待发群通知沿用原 UUID 并补上受权限保护的交接入口', async () => {
  const writer = await createTestUser(db, '旧通知迁移');
  const req = await createRequirement(writer, { title: '待发的需求', chatId: 'oc_older_card' });
  const im = new TestTransport();
  im.failOnce.add('oc_older_card');
  const send = vi.spyOn(im, 'sendToChat');
  const deps = { db, config, im };
  await processOutbox(deps);
  const receipt = await db.notificationDelivery.findFirstOrThrow({ where: { recipient: 'oc_older_card' } });
  const original = JSON.parse(receipt.message) as ImMessage;
  delete original.agentLink;
  const legacy = { ...original, title: '需求已关联本群', agentPrompt: '过期的话术' };
  await db.notificationDelivery.update({ where: { id: receipt.id }, data: {
    message: JSON.stringify(legacy), nextAttemptAt: new Date(0),
  } });
  await processOutbox(deps);
  const detail = config.publicUrl + '/requirements/' + req.id;
  expect(send).toHaveBeenLastCalledWith('oc_older_card', expect.objectContaining({
    link: { text: '打开需求', url: detail },
    title: `需求「${req.title}」`,
    agentLink: { text: '给 Agent 的需求链接', url: detail + '?handoff=agent' },
  }), receipt.id);
  expect(send.mock.lastCall?.[1]).not.toHaveProperty('agentPrompt');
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
  expect(im.calls.map(c => c.to).sort()).toEqual(['oc_after', 'oc_transferred', 'ou_joined_later']);
  for (const chat of ['oc_after', 'oc_transferred']) {
    const welcome = await db.notificationDelivery.findFirstOrThrow({ where: { recipient: chat } });
    const payload = JSON.parse(welcome.message) as ImMessage;
    expect(payload.title).toBe(`需求「${chat === 'oc_after' ? req.title : legacy.title}」`);
    expect(payload.lines).toContainEqual(expect.stringContaining('状态'));
    expect(payload.agentLink?.url).toBe(payload.link?.url + '?handoff=agent');
    expect(payload.lines.join('')).not.toContain('oc_before');
  }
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
