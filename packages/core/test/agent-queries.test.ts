import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  activity, activityInput, addComment, aggregate, aggregateInput, boardSummary, createIdea,
  createRequirement, createTask, createTopic, listComments, listIdeas, listRequirements,
  pageItems, type Ctx, type Db,
} from '../src/index.ts';
import { createTestDb, createTestUser } from '../src/testing.ts';

let db: Db;
let me: Ctx;
let other: Ctx;
beforeAll(async () => {
  db = await createTestDb();
  me = await createTestUser(db, '查询测试甲');
  other = await createTestUser(db, '查询测试乙');
});
afterAll(async () => db.$disconnect());

it('按同一名成员和职能筛选，并按节点类型核对看板', async () => {
  const topic = await createTopic(me, { name: '分项计数' });
  const members = [
    { user: me.actor.userId, duty: 'owner' as const, role: '设计' },
    { user: other.actor.userId, duty: 'member' as const, role: '测试' },
  ];
  await createRequirement(me, { title: '需求', topicId: topic.id, members });
  await createTask(me, { title: '任务', topicId: topic.id, members });
  const filters = { topicIds: [topic.id], includeTasks: true };
  expect((await aggregate(me, { ...filters, memberId: me.actor.userId, role: '测试' })).requirements).toHaveLength(0);
  expect((await aggregate(me, { ...filters, mine: true, role: '测试' })).tasks).toHaveLength(0);
  expect((await aggregate(me, { ...filters, memberId: other.actor.userId, role: '测试', mine: true })).tasks).toHaveLength(1);
  expect((await aggregate(me, { ...filters, memberIds: [me.actor.userId, other.actor.userId], roles: ['测试', '研发'] })).requirements).toHaveLength(1);
  expect((await aggregate(me, { ...filters, memberIds: [me.actor.userId], roles: ['测试', '研发'] })).requirements).toHaveLength(0);
  await expect(aggregate(me, { memberId: me.actor.userId, memberIds: [] })).rejects.toThrow('不能同时');
  await expect(aggregate(me, { role: '设计', roles: [] })).rejects.toThrow('不能同时');
  for (const field of ['type', 'status', 'priority']) {
    expect(aggregateInput.safeParse({ [field]: ['未知值'] }).success).toBe(false);
  }
  const all = await boardSummary(me, filters);
  expect(all.total).toBe(2);
  expect(all.byNodeType.requirement.byStatus).toEqual({ backlog: 1 });
  expect(all.byNodeType.task.byStatus).toEqual({ todo: 1 });
  expect((await boardSummary(me, { ...filters, includeTasks: false })).byNodeType.task.total).toBe(0);
});

it('甘特日期窗口仅匹配排期或活动，补回命中任务的父需求', async () => {
  const topic = await createTopic(me, { name: '跨期计划' });
  const r = await createRequirement(me, { title: '旧单边计划', plannedStartDate: '2024-03-01', topicId: topic.id });
  const t = await createTask(me, { title: '发布', requirementId: r.id, dueDate: '2024-03-15' });
  const input = { topicIds: [topic.id], includeTasks: true, from: '2024-03-14', to: '2024-03-16' };
  expect((await aggregate(me, input)).requirements.map(x => x.id)).toContain(r.id);
  const d = await aggregate(me, { ...input, dateMode: 'gantt' });
  expect(d.requirements).toHaveLength(0);
  expect(d.tasks.map(x => x.id)).toEqual([t.id]);
  expect(d.parentRequirements?.map(x => x.id)).toEqual([r.id]);
  const closed = await createTask(me, { title: '已结束但排期在窗口内', topicId: topic.id, status: 'done', dueDate: '2024-03-15' });
  const recorded = await createTask(me, { title: '只有执行时间', topicId: topic.id });
  await db.task.update({ where: { id: recorded.id }, data: { actualStartAt: new Date('2024-03-15T02:00:00Z') } });
  const gantt = { ...input, dateMode: 'gantt' as const };
  const taskIds = (extra: Partial<typeof gantt> & { includeClosed?: boolean; status?: ['done'] } = {}) => aggregate(me, { ...gantt, ...extra }).then(data => data.tasks.map(x => x.id));
  expect(await taskIds()).toEqual([t.id]);
  expect(await taskIds({ includeClosed: true })).toContain(closed.id);
  expect(await taskIds({ status: ['done'] })).toEqual([closed.id]);
  expect(await taskIds({ includeClosed: true })).not.toContain(recorded.id);
  expect((await aggregate(me, { topicIds: [topic.id], includeTasks: true, dateMode: 'gantt' })).tasks.find(x => x.id === recorded.id)?.actualStartAt).toBe('2024-03-15T02:00:00.000Z');
  expect(aggregateInput.safeParse({ from: '2024-02-30' }).success).toBe(false);
  await expect(aggregate(me, { from: '2024-03-10', to: '2024-03-01' })).rejects.toThrow('开始日期');
});

it('想法和需求翻页在活动时间相同的情况下保持确定顺序，末页准确', async () => {
  const a = await createIdea(me, { title: '第一页', tags: ['分页测试'] });
  const b = await createIdea(me, { title: '第二页', tags: ['分页测试'] });
  await db.idea.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { lastActivityAt: new Date(0) } });
  const ideas = (offset: number) => pageItems(
    input => listIdeas(me, { tags: ['分页测试'], ...input }), { limit: 1, offset },
  );
  const first = await ideas(0), second = await ideas(1);
  expect([first.items[0]?.id, second.items[0]?.id]).toEqual([a.id, b.id].sort());
  expect(first.nextOffset).toBe(1);
  expect(second.nextOffset).toBeNull();
  expect(second.hasMore).toBe(false);
  const topic = await createTopic(me, { name: '分页需求' });
  for (const title of ['版本一', '版本二']) await createRequirement(me, { title, topicId: topic.id });
  const all = await listRequirements(me, { topicId: topic.id });
  expect(await listRequirements(me, { topicId: topic.id, offset: 1, limit: 1 })).toEqual(all.slice(1));
});

it('最近动态按用户本地日期取半开区间，可以翻页、包含回复，评论读取可保留未读', async () => {
  await db.user.update({ where: { id: me.actor.userId }, data: { timezone: 'America/New_York' } });
  const topic = await createTopic(me, { name: '动态查询' });
  const node = { type: 'topic' as const, id: topic.id };
  const root = await addComment(me, { node, body: '旧讨论' });
  const reply = await addComment(other, { node, parentId: root.id, body: '本周进展' });
  const top = await addComment(me, { node, body: '独立进展' });
  const outside = await addComment(me, { node, body: '明天的记录' });
  const at = (id: string, iso: string) => db.comment.update({ where: { id }, data: { createdAt: new Date(iso) } });
  await at(root.id, '2025-03-09T04:59:59Z');
  await at(top.id, '2025-03-09T05:00:00Z');
  await at(reply.id, '2025-03-10T03:59:59.999Z');
  await at(outside.id, '2025-03-10T04:00:00Z');
  const range = { topicId: topic.id, from: '2025-03-09', to: '2025-03-09' };
  expect((await activity(me, range)).map(c => c.id)).toEqual([top.id]);
  expect((await activity(me, { ...range, includeReplies: true })).map(c => c.id)).toEqual([reply.id, top.id]);
  expect((await activity(me, { ...range, includeReplies: true, offset: 1, limit: 1 })).map(c => c.id)).toEqual([top.id]);
  expect(activityInput.safeParse({ to: '2025-02-29' }).success).toBe(false);
  const view = () => db.nodeView.findFirst({ where: { userId: me.actor.userId, nodeId: topic.id } });
  await listComments(me, { node, markRead: false });
  expect(await view()).toBeNull();
  await listComments(me, { node });
  expect(await view()).not.toBeNull();
});
