import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { aggregate, boardSummary, createRequirement, createTask, createTopic, listTasks, myItems, overview, updateRequirement, updateTask, type Ctx, type Db } from '../src/index.ts';
import { createTestDb, createTestUser } from '../src/testing.ts';
let db: Db; let ctx: Ctx;
beforeAll(async () => { db = await createTestDb(); ctx = await createTestUser(db, '虚构成员'); });
afterAll(async () => { await db.$disconnect(); });
it('概览依据关闭时间过滤，未知关闭时间不按最后活动时间猜测', async () => {
  const topic = await createTopic(ctx, { name: '历史关闭时间示例' });
  const old = await createRequirement(ctx, { title: '很早完成', topicId: topic.id });
  await updateRequirement(ctx, { id: old.id, status: 'done' });
  await db.requirement.update({ where: { id: old.id }, data: { actualDoneAt: new Date(Date.now() - 8 * 86400000), lastActivityAt: new Date() } });
  const unknown = await createRequirement(ctx, { title: '关闭时间未知', topicId: topic.id });
  await db.requirement.update({ where: { id: unknown.id }, data: { status: 'cancelled', lastActivityAt: new Date(0) } });
  const ids = (await overview(ctx, { topicId: topic.id })).requirements.map(r => r.id);
  expect(ids).not.toContain(old.id);
  expect(ids).toContain(unknown.id);
});
it('我的和概览隐藏已关闭需求下的未完成任务，保留独立任务', async () => {
  const topic = await createTopic(ctx, { name: '任务过滤示例' });
  const requirement = await createRequirement(ctx, { title: '关闭的示例需求', topicId: topic.id });
  const attached = await createTask(ctx, { title: '关联任务', requirementId: requirement.id, assigneeId: ctx.actor.userId, reviewerId: ctx.actor.userId, status: 'to_review' });
  const standalone = await createTask(ctx, { title: '独立任务', topicId: topic.id, assigneeId: ctx.actor.userId, status: 'in_progress' });
  await updateRequirement(ctx, { id: requirement.id, status: 'done', openTasks: 'keep' });
  const mine = await myItems(ctx);
  expect(mine.doingTasks.map(t => t.id)).not.toContain(attached.id);
  expect(mine.toReview.map(t => t.id)).not.toContain(attached.id);
  expect(mine.doingTasks.map(t => t.id)).toContain(standalone.id);
  expect((await listTasks(ctx, { topicId: topic.id })).map(t => t.id)).not.toContain(attached.id);
  expect((await listTasks(ctx, { topicId: topic.id, includeClosed: true })).map(t => t.id)).toContain(attached.id);
  const summary = await overview(ctx, { topicId: topic.id, groupBy: 'member' });
  expect(summary.people?.flatMap(p => p.tasks).map(t => t.id)).not.toContain(attached.id);
  expect(summary.people?.flatMap(p => p.tasks).map(t => t.id)).toContain(standalone.id);
});
it('批量聚合成员、任务计数、状态、日期范围及阻塞', async () => {
  const topic = await createTopic(ctx, { name: '虚构方向' });
  const r = await createRequirement(ctx, { title: '示例需求', topicId: topic.id, plannedStartDate: '2020-01-01', dueDate: '2020-02-01', members: [{ user: ctx.actor.userId, duty: 'owner', role: '研发' }] });
  await createTask(ctx, { title: '示例任务', requirementId: r.id });
  await updateRequirement(ctx, { id: r.id, blocked: true, blockedReason: '等待输入' });
  const result = await aggregate(ctx, { topicIds: [topic.id], mine: true, role: '研发', from: '2019-12-01', to: '2020-03-01' });
  expect(result.requirements).toHaveLength(1);
  expect(result.requirements[0]?.taskCounts.total).toBe(1);
  expect((await aggregate(ctx, { includeTasks: true, topicIds: [topic.id] })).tasks).toHaveLength(1);
  await expect(aggregate(ctx, { topicIds: ['不存在的方向'] })).rejects.toThrow('找不到 Topic');
  await expect(aggregate(ctx, { memberId: '不存在的成员' })).rejects.toThrow('找不到用户');
  expect((await aggregate(ctx, { topicIds: ['虚构方向'], memberId: '虚构成员' })).requirements.map(x => x.id)).toContain(r.id);
  const summary = await boardSummary(ctx, { topicIds: [topic.id] });
  expect(summary.byTopic['虚构方向']).toBe(2);
  expect(summary.byPerson).toBeUndefined();
  expect((await boardSummary(ctx, { topicIds: [topic.id], includePersonSummary: true })).byPerson?.[ctx.actor.userId]).toBeGreaterThan(0);
  expect(summary.overdue.map(x => x.id)).toContain(r.id);
  expect(summary.blocked.map(x => x.id)).toContain(r.id);
});

it('按用户时区判断跨 UTC 零点的逾期日期', async () => {
  const r = await createRequirement(ctx, { title: '时区边界', dueDate: '2026-01-01' });
  await db.user.update({ where: { id: ctx.actor.userId }, data: { timezone: 'Asia/Shanghai' } });
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-01-01T18:00:00Z'));
    expect((await aggregate(ctx, { overdue: true })).requirements.map(x => x.id)).toContain(r.id);
    expect((await boardSummary(ctx)).overdue.map(x => x.id)).toContain(r.id);
    await db.user.update({ where: { id: ctx.actor.userId }, data: { timezone: 'UTC' } });
    expect((await aggregate(ctx, { overdue: true })).requirements.map(x => x.id)).not.toContain(r.id);
    vi.setSystemTime(new Date('2026-01-02T04:00:00Z'));
    await db.user.update({ where: { id: ctx.actor.userId }, data: { timezone: 'America/Los_Angeles' } });
    expect((await aggregate(ctx, { overdue: true })).requirements.map(x => x.id)).not.toContain(r.id);
    expect((await boardSummary(ctx)).overdue.map(x => x.id)).not.toContain(r.id);
  } finally { vi.useRealTimers(); }
});

it('任务计划开始日期校验、更新及聚合返回', async () => {
  await expect(createTask(ctx, { title: '错误排期', plannedStartDate: '2026-12-10', dueDate: '2026-12-09' })).rejects.toThrow('计划开始日期不能晚于截止日期');
  const task = await createTask(ctx, { title: '计划任务', plannedStartDate: '2026-12-01', dueDate: '2026-12-10' });
  expect(task.plannedStartDate).toBe('2026-12-01');
  await expect(updateTask(ctx, { id: task.id, dueDate: '2026-11-30' })).rejects.toThrow('计划开始日期不能晚于截止日期');
  expect((await updateTask(ctx, { id: task.id, plannedStartDate: null })).plannedStartDate).toBeNull();
  await updateTask(ctx, { id: task.id, plannedStartDate: '2026-12-03' });
  expect((await aggregate(ctx, { includeTasks: true })).tasks.find(t => t.id === task.id)?.plannedStartDate).toBe('2026-12-03');
});

it('聚合的已关闭任务使用完成时间、关闭事件或更新时间作为统一关闭时间', async () => {
  const task = await createTask(ctx, { title: '关闭时间示例', plannedStartDate: '2026-01-01' });
  await updateTask(ctx, { id: task.id, status: 'cancelled', reason: '示例' });
  const events = await db.comment.findMany({ where: { nodeType: 'task', nodeId: task.id, kind: 'system' } });
  const closeEvent = events.find(e => e.event?.includes('cancelled'))!;
  const closedAt = new Date('2026-02-02T00:00:00Z');
  await db.comment.update({ where: { id: closeEvent.id }, data: { createdAt: closedAt } });
  await db.task.update({ where: { id: task.id }, data: { updatedAt: new Date('2026-03-01T00:00:00Z') } });
  const get = async () => (await aggregate(ctx, { includeTasks: true })).tasks.find(t => t.id === task.id)!;
  expect((await get()).closedAt).toBe(closedAt.toISOString());
  expect((await aggregate(ctx, { includeTasks: true, from: '2026-02-03' })).tasks.map(t => t.id)).not.toContain(task.id);
  await db.comment.delete({ where: { id: closeEvent.id } });
  expect((await get()).closedAt).toBe('2026-03-01T00:00:00.000Z');
  await db.task.update({ where: { id: task.id }, data: { actualDoneAt: new Date('2026-01-15T00:00:00Z') } });
  expect((await get()).closedAt).toBe('2026-01-15T00:00:00.000Z');
});

it('任务分页按稳定顺序覆盖超出单页的数据', async () => {
  const topic = await createTopic(ctx, { name: '分页测试方向' });
  for (let i = 0; i < 5; i++) await createTask(ctx, { title: `分页任务 ${i}`, topicId: topic.id });
  const all = await listTasks(ctx, { topicId: topic.id, limit: 200 });
  const first = await listTasks(ctx, { topicId: topic.id, limit: 2, offset: 0 });
  const second = await listTasks(ctx, { topicId: topic.id, limit: 2, offset: 2 });
  const last = await listTasks(ctx, { topicId: topic.id, limit: 2, offset: 4 });
  expect([...first, ...second, ...last].map(t => t.id)).toEqual(all.map(t => t.id));
  expect(new Set([...first, ...second, ...last].map(t => t.id)).size).toBe(5);
});
