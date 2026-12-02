import {
  createRequirement, createTask, createTopic, finishRequirements, updateRequirement, updateTask, updateTopic, type Db,
} from '@vspace/core';
import { createTestDb, createTestUser } from '@vspace/core/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { planDelivery } from '../src/notify/rules.ts';

let db: Db;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.$disconnect(); });

async function recipients(nodeId: string) {
  const comment = await db.comment.findFirstOrThrow({
    where: { nodeId, kind: 'system' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const delivery = await planDelivery(db, comment, 'https://example.test');
  return {
    people: delivery.direct.map((item) => item.userId).sort(),
    groups: delivery.chats.map((item) => item.chatId).sort(),
  };
}

it('任务关键事件送达本层和直属需求，按用户和群去重，尊重个人通知偏好', async () => {
  const [topicOwner, reqCreator, reqMember, both, taskCreator, reviewer, muted] = await Promise.all([
    createTestUser(db, '方向负责人'), createTestUser(db, '需求发起人'), createTestUser(db, '需求成员'),
    createTestUser(db, '跨层负责人'), createTestUser(db, '任务发起人'), createTestUser(db, '验收人'),
    createTestUser(db, '已关闭通知'),
  ]);
  await db.user.update({ where: { id: muted.actor.userId }, data: { notifyEnabled: false } });
  const topic = await createTopic(topicOwner, { name: '方向一', chatId: 'topic', ownerId: topicOwner.actor.userId });
  const req = await createRequirement(reqCreator, {
    title: '需求一', topicId: topic.id, chatId: 'req',
    members: [{ user: both.actor.userId, duty: 'owner' }, { user: reqMember.actor.userId, duty: 'member' }],
  });
  const task = await createTask(taskCreator, {
    title: '任务一', requirementId: req.id, chatId: 'task',
    members: [
      { user: both.actor.userId, duty: 'owner' }, { user: reviewer.actor.userId, duty: 'reviewer' },
      { user: muted.actor.userId, duty: 'owner' },
    ],
  });
  expect(await recipients(task.id)).toEqual({
    people: [reqCreator, reqMember, both, reviewer].map((c) => c.actor.userId).sort(), groups: ['req', 'task'],
  });

  await updateTask(both, { id: task.id, status: 'to_review' });
  expect(await recipients(task.id)).toEqual({ people: [reviewer.actor.userId], groups: ['task'] });

  await updateTask(reviewer, { id: task.id, status: 'done', chatId: 'req' });
  expect(await recipients(task.id)).toEqual({
    people: [reqCreator, reqMember, both, taskCreator].map((c) => c.actor.userId).sort(), groups: ['req'],
  });
});

it('直属 Topic 的任务向上一级通知，普通进度使用任务自己的群', async () => {
  const creator = await createTestUser(db, '方向发起人');
  const owner = await createTestUser(db, '直属负责人');
  const author = await createTestUser(db, '操作人');
  const topic = await createTopic(creator, { name: '方向二', chatId: 'top', ownerId: owner.actor.userId });
  const task = await createTask(author, { title: '直属任务', topicId: topic.id });
  const interested = [creator.actor.userId, owner.actor.userId].sort();
  expect(await recipients(task.id)).toEqual({ people: interested, groups: ['top'] });
  await updateTask(author, { id: task.id, status: 'in_progress' });
  expect(await recipients(task.id)).toEqual({ people: [], groups: [] });
  await updateTask(author, { id: task.id, status: 'to_review' });
  expect(await recipients(task.id)).toEqual({ people: [owner.actor.userId], groups: [] });
  await updateTask(author, { id: task.id, blocked: true, blockedReason: '需要处理依赖' });
  expect(await recipients(task.id)).toEqual({ people: [owner.actor.userId], groups: [] });
  await updateTask(author, { id: task.id, status: 'cancelled' });
  expect(await recipients(task.id)).toEqual({ people: interested, groups: ['top'] });
});

it('需求向直属 Topic 发送关键消息，Topic 归档送达其负责人和发起人', async () => {
  const creator = await createTestUser(db, '主题创建者');
  const author = await createTestUser(db, '需求创建者');
  const owner = await createTestUser(db, '主题主管');
  const topic = await createTopic(creator, { name: '方向三', ownerId: owner.actor.userId, chatId: 'top' });
  expect(await recipients(topic.id)).toEqual({ people: [owner.actor.userId], groups: ['top'] });
  const req = await createRequirement(author, { title: '需求三', topicId: topic.id, chatId: 'req' });
  const interested = [creator.actor.userId, owner.actor.userId].sort();
  expect(await recipients(req.id)).toEqual({ people: interested, groups: ['req', 'top'] });
  await updateRequirement(author, { id: req.id, status: 'rolling_out' });
  expect(await recipients(req.id)).toEqual({ people: [], groups: ['req'] });
  await updateRequirement(author, { id: req.id, status: 'done' });
  expect(await recipients(req.id)).toEqual({ people: interested, groups: ['req', 'top'] });
  await updateTopic(author, { id: topic.id, archived: true });
  expect(await recipients(topic.id)).toEqual({ people: interested, groups: ['top'] });
});

it('开工只通知任务群，级联结项和历史导入只留痕', async () => {
  const ctx = await createTestUser(db, '操作人三');
  const req = await createRequirement(ctx, { title: '含有级联的需求', chatId: 'req' });
  const task = await createTask(ctx, { title: '联动任务', requirementId: req.id, chatId: 'task' });
  await updateTask(ctx, { id: task.id, status: 'in_progress' });
  expect(await recipients(task.id)).toEqual({ people: [], groups: ['task'] });
  expect(await recipients(req.id)).toEqual({ people: [], groups: [] });

  async function expectSkippedTask(taskId: string) {
    const comment = await db.comment.findFirstOrThrow({
      where: { nodeId: taskId, event: { contains: '"field":"status"' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const queued = await db.outbox.findFirstOrThrow({ where: { commentId: comment.id } });
    expect(queued.status).toBe('skipped');
  }
  await updateRequirement(ctx, { id: req.id, status: 'done', openTasks: 'done' });
  await expectSkippedTask(task.id);
  expect((await recipients(req.id)).groups).toEqual(['req']);

  const req2 = await createRequirement(ctx, { title: '批量收尾' });
  const task2 = await createTask(ctx, { title: '子任务二', requirementId: req2.id });
  await finishRequirements(ctx, { ids: [req2.id], openTasks: 'cancel' });
  await expectSkippedTask(task2.id);

  const req3 = await createRequirement(ctx, { title: '取消需求' });
  const task3 = await createTask(ctx, { title: '子任务三', requirementId: req3.id });
  await updateRequirement(ctx, { id: req3.id, status: 'cancelled', reason: '调整排期' });
  await expectSkippedTask(task3.id);

  const imported = await createTask({ db, actor: { ...ctx.actor, via: 'agent', historicalImport: true } }, {
    title: '历史任务', requirementId: req.id, chatId: 'imported-task',
  });
  expect(await recipients(imported.id)).toEqual({ people: [], groups: [] });
});
