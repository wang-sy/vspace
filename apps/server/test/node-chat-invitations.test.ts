import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRequirement, createTopic, updateRequirement, type Ctx, type Db } from '@vspace/core';
import { createTestDb, createTestUser } from '@vspace/core/testing';
import { loadConfig } from '../src/config.ts';
import { sha256 } from '../src/auth/crypto.ts';
import type { Deps } from '../src/http.ts';
import { ImRequestRejected, NoopAdapter } from '../src/im/adapter.ts';
import { manageNodeChat } from '../src/im/node-chats.ts';
import { retryNodeInvitations } from '../src/im/node-chat-invitations.ts';
import { startWorker } from '../src/notify/worker.ts';

class Bot extends NoopAdapter {
  members = new Set<string>();
  failures = new Set<string>();
  approvals = new Set<string>();
  directory = new Map<string, string>();
  requests: string[][] = [];
  internal = true;
  inChat = true;
  approvalRequired?: boolean;
  error?: Error;
  async isInChat() { return this.inChat; }
  async isInternalPrivateChat() { return this.internal; }
  async inspectChat() { return { internalPrivate: this.internal, approvalRequired: this.approvalRequired }; }
  async createChat() { return 'oc_pilot'; }
  async missingChatMembers(_chat: string, ids: string[]) { return ids.filter(id => !this.members.has(id)); }
  async lookupOpenIdsByEmail(emails: string[]) { return new Map(emails.flatMap(e => this.directory.has(e) ? [[e, this.directory.get(e)!] as const] : [])); }
  async inviteToChat(_chat: string, ids: string[]) {
    this.requests.push(ids);
    if (this.error) throw this.error;
    const failed = ids.filter(id => this.failures.has(id));
    const pending = ids.filter(id => this.approvals.has(id));
    for (const id of ids) if (!failed.includes(id) && !pending.includes(id)) this.members.add(id);
    return { failed, pending };
  }
}

let db: Db, ctx: Ctx, deps: Deps, im: Bot;
const env = { VSPACE_FEISHU_LOGIN: 'true', FEISHU_APP_ID: 'cli_vspace', FEISHU_APP_SECRET: 'synthetic', FEISHU_TENANT_KEY: 'tenant' };
const bind = (userId: string, openId: string) => db.feishuIdentity.create({ data: { appId: env.FEISHU_APP_ID, tenantKey: 'tenant', userId, openId } });
const due = () => db.nodeChatInvitation.updateMany({ data: { nextAttemptAt: new Date(0) } });
beforeEach(async () => {
  db = await createTestDb();
  ctx = await createTestUser(db, 'operator');
  im = new Bot();
  Object.defineProperty(im, 'name', { value: 'feishu' });
  deps = { db, im, config: loadConfig(env) };
  await bind(ctx.actor.userId, 'ou_operator');
});
afterEach(async () => { await db.$disconnect(); });

it('只补邀明确同步过且仍参与的人，首次飞书登录后由定时任务完成，支持关闭通知的部署与并发 worker', async () => {
  const later = (await createTestUser(db, 'later')).actor.userId;
  const former = (await createTestUser(db, 'former')).actor.userId;
  const newcomer = (await createTestUser(db, 'newcomer')).actor.userId;
  const req = await createRequirement(ctx, { title: '试点', participantIds: [later, former] });
  const node = { type: 'requirement' as const, id: req.id };
  expect(await manageNodeChat(deps, ctx, node, { action: 'create' })).toMatchObject({ created: true, uninvitedCount: 2 });
  await updateRequirement(ctx, { id: req.id, participantIds: [later, newcomer] });
  await Promise.all([bind(later, 'ou_later'), bind(former, 'ou_former'), bind(newcomer, 'ou_new')]);
  await due();
  const restarted = { db, im, config: loadConfig({ ...env, NOTIFICATIONS_ENABLED: 'false' }) };
  const stop = startWorker(restarted, 10);
  try {
    await Promise.all([retryNodeInvitations(restarted), retryNodeInvitations(restarted)]);
    await vi.waitFor(() => expect(im.members).toEqual(new Set(['ou_operator','ou_later'])));
    expect(await db.nodeChatInvitation.count()).toBe(0);
    expect(im.requests.flat().filter(id => id === 'ou_later')).toHaveLength(1);
  } finally { stop(); }
});

it('发布范围扩大后使用当前应用的已验证名册地址，无需该成员登录或再次点击', async () => {
  const member = await createTestUser(db, 'roster');
  const user = await db.user.findUniqueOrThrow({ where: { id: member.actor.userId } });
  const email = 'roster@example.test';
  const config = loadConfig({ ...env, AUTH_KNTECH_ENV: 'dev', PUBLIC_URL: 'https://vspace.dev.knoffice.tech' });
  config.kntech!.members = [{ imUserId: user.imUserId, emailSha256: sha256(email), enterpriseEmail: email }];
  config.kntech!.emailDomains = ['example.test'];
  deps.config = config;
  const topic = await createTopic(ctx, { name: '目录范围', ownerId: user.id });
  const node = { type: 'topic' as const, id: topic.id };
  await manageNodeChat(deps, ctx, node, { action: 'bind', chatId: 'oc_existing' });
  await retryNodeInvitations(deps);
  expect(im.requests).toEqual([]);
  expect(await db.nodeChatInvitation.count()).toBe(0);
  expect(await manageNodeChat(deps, ctx, node, { action: 'create' })).toMatchObject({ created: false, uninvitedCount: 1 });
  im.directory.set(email, 'ou_roster');
  await due();
  const stop = startWorker({ ...deps, config: { ...config, notificationsEnabled: false } }, 10);
  try {
    await vi.waitFor(() => expect(im.members.has('ou_roster')).toBe(true));
    expect(await db.nodeChatInvitation.count()).toBe(0);
  } finally { stop(); }
});

it('更换应用、租户、外部群或机器人离群时不投递，解绑后再绑回同一群不复活旧邀请', async () => {
  const userId = (await createTestUser(db, 'later')).actor.userId;
  const req = await createRequirement(ctx, { title:'隔离', ownerId:userId });
  const node = { type: 'requirement' as const, id:req.id };
  await manageNodeChat(deps, ctx, node, { action:'create' });
  await bind(userId, 'ou_later');
  await due();
  for (const change of [{ FEISHU_APP_ID:'other' }, { FEISHU_TENANT_KEY:'other' }]) {
    await retryNodeInvitations({ ...deps, config:loadConfig({ ...env, ...change }) });
  }
  im.internal = false;
  await retryNodeInvitations(deps);
  im.internal = true;
  im.inChat = false;
  await due();
  await retryNodeInvitations(deps);
  im.inChat = true;
  expect(im.members.has('ou_later')).toBe(false);
  await updateRequirement(ctx, { id:req.id, chatId:null });
  await manageNodeChat(deps, ctx, node, { action:'bind', chatId:'oc_pilot' });
  await due();
  await retryNodeInvitations(deps);
  expect(await db.nodeChatInvitation.count()).toBe(0);
  expect(im.members.has('ou_later')).toBe(false);
});

it('逐人处理不可用和待审批的回执，已入群、已提交审批和管理员手工加群的成员不会被重复邀请', async () => {
  const member = (await createTestUser(db, 'approval')).actor.userId;
  const outside = (await createTestUser(db, 'outside')).actor.userId;
  await Promise.all([bind(member, 'ou_approval'), bind(outside, 'ou_outside')]);
  im.approvals.add('ou_approval');
  im.failures.add('ou_outside');
  const req = await createRequirement(ctx, { title:'审批', participantIds:[member,outside] });
  const node = { type: 'requirement' as const, id:req.id };
  expect(await manageNodeChat(deps, ctx, node, { action:'create' })).toMatchObject({ pendingCount:1, uninvitedCount:1 });
  im.failures.clear();
  await due();
  await retryNodeInvitations(deps);
  expect(im.requests.flat().filter(id => id === 'ou_approval')).toHaveLength(1);
  expect(im.requests.flat().filter(id => id === 'ou_outside')).toHaveLength(2);
  expect(await manageNodeChat(deps, ctx, node, { action:'create' })).toMatchObject({ pendingCount:1, uninvitedCount:0 });
  im.members.add('ou_approval');
  await due();
  await retryNodeInvitations(deps);
  expect(await db.nodeChatInvitation.count()).toBe(0);
  expect(im.requests.flat().filter(id => id === 'ou_approval')).toHaveLength(1);
  expect(im.requests.flat().filter(id => id === 'ou_operator')).toHaveLength(1);
});

it('有明确拒绝时自动重试，响应不确定时只核实真实成员，不重复提交可能仍待审批的邀请', async () => {
  const topic = await createTopic(ctx, { name: '不确定响应' });
  const node = { type: 'topic' as const, id:topic.id };
  im.error = new ImRequestRejected('unavailable');
  await manageNodeChat(deps, ctx, node, { action:'create' });
  expect((await db.nodeChatInvitation.findFirstOrThrow()).status).toBe('waiting');
  im.error = new Error('network response lost');
  await due();
  await retryNodeInvitations(deps);
  im.error = undefined;
  await due();
  await retryNodeInvitations(deps);
  expect(im.requests).toHaveLength(2);
  im.members.add('ou_operator');
  await due();
  await retryNodeInvitations(deps);
  expect(await db.nodeChatInvitation.count()).toBe(0);
});


it('发送时与恢复时均确认无需审批，响应丢失且仍未入群的成员会自动补邀', async () => {
  const node = { type: 'topic' as const, id: (await createTopic(ctx, { name: '无审批试点' })).id };
  im.approvalRequired = false;
  im.error = new Error('connection lost');
  await manageNodeChat(deps, ctx, node, { action: 'create' });
  expect((await db.nodeChatInvitation.findFirstOrThrow()).status).toBe('sending_no_approval');
  im.error = undefined;
  await manageNodeChat(deps, ctx, node, { action: 'create' });
  expect(im.requests).toHaveLength(1);
  im.approvalRequired = true;
  await due();
  await retryNodeInvitations(deps);
  expect(im.requests).toHaveLength(1);
  im.approvalRequired = false;
  await due();
  await retryNodeInvitations(deps);
  expect(im.members.has('ou_operator')).toBe(true);
  expect(await db.nodeChatInvitation.count()).toBe(0);
});
