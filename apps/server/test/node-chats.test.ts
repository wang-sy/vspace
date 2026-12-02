import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTask, createRequirement, createTopic, getTask, type Ctx, type Db } from '@vspace/core';
import { createTestDb, createTestUser } from '@vspace/core/testing';
import { createApp } from '../src/app.ts';
import { issueApiToken } from '../src/auth/session.ts';
import { loadConfig } from '../src/config.ts';
import type { Deps } from '../src/http.ts';
import { NoopAdapter } from '../src/im/adapter.ts';
import { manageNodeChat } from '../src/im/node-chats.ts';
import { toolMap } from '../src/tools.ts';

class FakeBot extends NoopAdapter {
  readonly chats = new Map<string, string>();
  readonly members = new Set<string>();
  loseNextResponse = false;
  async createChat(_name: string, key: string) {
    const id = this.chats.get(key) ?? 'oc_' + (this.chats.size + 1);
    this.chats.set(key, id);
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw new Error('simulated disconnect');
    }
    return id;
  }
  async isInChat(id: string) { return [...this.chats.values()].includes(id) || id === 'oc_existing' || id === 'oc_public'; }
  async isInternalPrivateChat(id: string) { return id !== 'oc_public'; }
  async missingChatMembers(_id: string, ids: string[]) { return ids.filter(id => !this.members.has(id)); }
  async inviteToChat(_id: string, ids: string[]) {
    for (const id of ids) this.members.add(id);
    return { failed: [], pending: [] };
  }
}

let db: Db, ctx: Ctx, deps: Deps;
const im = new FakeBot();
beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestUser(db, 'operator');
  const config = loadConfig({ VSPACE_FEISHU_LOGIN: 'true', FEISHU_APP_ID: 'vspace-test', FEISHU_APP_SECRET: 'dummy', FEISHU_TENANT_KEY: 'test' });
  deps = { db, config, im };
  await db.feishuIdentity.create({ data: { appId: 'vspace-test', tenantKey: 'test', openId: 'ou_operator', userId: ctx.actor.userId } });
});
afterAll(async () => { await db.$disconnect(); });

it('uses one Feishu request key after a lost response, and reports unmapped members', async () => {
  const owner = await createTestUser(db, 'owner-without-app-binding');
  const parent = await createRequirement(ctx, { title: '需求', ownerId: owner.actor.userId });
  const task = await createTask(ctx, { title: '任务', requirementId: parent.id });
  const node = { type: 'task' as const, id: task.id };
  im.loseNextResponse = true;
  await expect(manageNodeChat(deps, ctx, node, { action: 'create' })).rejects.toThrow();
  const retry = () => manageNodeChat(deps, ctx, node, { action: 'create' });
  const [a, b] = await Promise.all([retry(), retry()]);
  expect(a.chatId).toBe(b.chatId);
  // Either request can observe the invitation while its peer holds the sending lease.
  expect([a.uninvitedCount, b.uninvitedCount]).toContain(1);
  expect(await db.nodeChatInvitation.findMany({
    where: { nodeId: task.id, chatId: a.chatId! }, select: { userId: true },
  })).toEqual([{ userId: owner.actor.userId }]);
  expect((await getTask(ctx, task.id)).chatId).toBe(a.chatId);
  expect(im.chats.size).toBe(1);
  expect(im.members).toEqual(new Set(['ou_operator']));
  expect(await db.comment.count({ where: { nodeId: task.id, event: { contains: '"field":"chatId"' } } })).toBe(1);
});

it('binds a reachable chat with no invites, rejects an absent bot and supports explicit unlinking through the Agent tool', async () => {
  const topic = await createTopic(ctx, { name: '方向' });
  const run = (chatId: string | null) => toolMap.get('manage_node_chat')!.run({ ...ctx, deps }, { nodeType: 'topic', id: topic.id, action: 'bind', chatId });
  await expect(run('oc_public')).rejects.toThrow('仅可绑定本企业的飞书私有群');
  await expect(run('oc_absent')).rejects.toThrow('先将 VSpace 机器人加入');
  expect(await run('oc_existing')).toMatchObject({ chatId: 'oc_existing', created: false });
  expect((await manageNodeChat(deps, ctx, { type: 'topic', id: topic.id }, { action: 'create' })).chatId).toBe('oc_existing');
  expect(await run(null)).toMatchObject({ chatId: null });
});

it('serves the same chat binding over REST and the CLI endpoint', async () => {
  const app = createApp(deps);
  const requirement = await createRequirement(ctx, { title: '协作群接入' });
  const { accessToken } = await issueApiToken(deps, { userId: ctx.actor.userId, kind: 'cli', clientName: 'chat-test' });
  const post = (path: string, body: unknown, authenticated = true) => app.request(path, {
    method: 'POST', body: JSON.stringify(body),
    headers: {
      'content-type': 'application/json', accept: 'application/json',
      ...(authenticated && { authorization: 'Bearer ' + accessToken }),
    },
  });
  const resource = '/api/requirements/' + requirement.id + '/chat';
  const node = { nodeType: 'requirement', id: requirement.id };
  expect((await post(resource, { action: 'create' }, false)).status).toBe(401);
  for (const chatId of [
    'https://example.org/client/chat/open?openChatId=oc_existing',
    'https://applink.feishu.cn/client/chat/open?openChatId=oc_existing&openChatId=oc_another',
    'https://applink.feishu.cn/share/chat?token=test',
  ]) {
    expect((await post(resource, { action: 'bind', chatId })).status).toBe(400);
  }
  const existingLink = 'https://applink.feishu.cn/client/chat/open?openChatId=oc_existing';
  expect(await (await post(resource, { action: 'bind', chatId: existingLink })).json()).toMatchObject({ chatId: 'oc_existing' });
  expect(await (await post(resource, { action: 'bind', chatId: 'oc_existing' })).json()).toMatchObject({ chatId: 'oc_existing' });
  expect(await (await post('/api/tools/manage_node_chat', { ...node, action: 'create' })).json()).toMatchObject({ chatId: 'oc_existing', created: false });
  const reply = await post('/api/tools/manage_node_chat', { ...node, action: 'bind', chatId: null });
  expect(reply.status).toBe(200);
  expect(await reply.json()).toMatchObject({ chatId: null });
  expect((await db.requirement.findUniqueOrThrow({ where: { id: requirement.id } })).chatId).toBeNull();
});

it('KNTech 主登录期间只允许显式试点应用建群、同步和绑定，并沿用同一群边界', async () => {
  const node = { type: 'task' as const, id: (await createTask(ctx, { title: '试点任务' })).id };
  const env = {
    AUTH_KNTECH_ENV: 'dev', PUBLIC_URL: 'https://vspace.dev.knoffice.tech',
    FEISHU_APP_ID: 'vspace-test', FEISHU_APP_SECRET: 'dummy', FEISHU_TENANT_KEY: 'test',
  };
  const ordinary = { ...deps, config: loadConfig(env) };
  const pilot = { ...deps, config: loadConfig({ ...env, VSPACE_FEISHU_LOGIN_PILOT_APP_ID: env.FEISHU_APP_ID }) };
  expect(pilot.config.kntech).toBeTruthy();
  expect(pilot.config.dedicatedFeishuLogin).toBe(false);

  await expect(manageNodeChat(ordinary, ctx, node, { action: 'bind', chatId: 'oc_existing' })).rejects.toThrow('专属飞书应用');
  await expect(manageNodeChat(ordinary, ctx, node, { action: 'create' })).rejects.toThrow('专属飞书应用');
  await expect(manageNodeChat(pilot, ctx, node, { action: 'bind', chatId: 'oc_absent' })).rejects.toThrow('先将 VSpace 机器人加入');
  await expect(manageNodeChat(pilot, ctx, node, { action: 'bind', chatId: 'oc_public' })).rejects.toThrow('仅可绑定本企业的飞书私有群');

  const created = await manageNodeChat(pilot, ctx, node, { action: 'create' });
  expect(created.created).toBe(true);
  expect(await manageNodeChat(pilot, ctx, node, { action: 'create' })).toMatchObject({ created: false, chatId: created.chatId });
  await expect(manageNodeChat(ordinary, ctx, node, { action: 'create' })).rejects.toThrow('专属飞书应用');
  expect(await manageNodeChat(pilot, ctx, node, { action: 'bind', chatId: 'oc_existing' })).toMatchObject({ chatId: 'oc_existing' });
});
