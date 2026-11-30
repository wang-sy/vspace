import { afterAll, beforeAll, expect, it } from 'vitest';
import { confirmRequirementActive, createRequirement, createTask, createTopic, finishRequirements, getRequirement, getTopic, listCleanupCandidates, mergeTopics, updateRequirement, updateTask, type Ctx, type Db } from '../src/index.ts';
import { createTestDb, createTestUser } from '../src/testing.ts';

let db: Db;
let ctx: Ctx;
beforeAll(async () => { db = await createTestDb(); ctx = await createTestUser(db, '示例用户'); });
afterAll(async () => { await db.$disconnect(); });

it('批量完成按指定方式处理任务，保留时返回提示，并在输入无效时整体不变', async () => {
  const a = await createRequirement(ctx, { title: '批量示例甲' });
  const b = await createRequirement(ctx, { title: '批量示例乙' });
  const ta = await createTask(ctx, { title: '任务甲', requirementId: a.id });
  const tb = await createTask(ctx, { title: '任务乙', requirementId: b.id });
  await expect(finishRequirements(ctx, { ids: [a.id, '不存在'], openTasks: 'done' })).rejects.toThrow();
  expect((await getRequirement(ctx, a.id)).status).not.toBe('done');
  await finishRequirements(ctx, { ids: [a.id], openTasks: 'done' });
  expect((await db.task.findUniqueOrThrow({ where: { id: ta.id } })).actualDoneAt).not.toBeNull();
  const result = await finishRequirements(ctx, { ids: [b.title], openTasks: 'keep' });
  expect(result.keptOpenTasks[0]?.openTasks).toBe(1);
  expect((await db.task.findUniqueOrThrow({ where: { id: tb.id } })).status).toBe('todo');
  await finishRequirements(ctx, { ids: [b.id], openTasks: 'cancel' });
  expect((await db.task.findUniqueOrThrow({ where: { id: tb.id } })).status).toBe('cancelled');
  const c = await createRequirement(ctx, { title: '批量示例丙' });
  const d = await createRequirement(ctx, { title: '批量示例丁' });
  const tc = await createTask(ctx, { title: '任务丙', requirementId: c.id });
  const td = await createTask(ctx, { title: '任务丁', requirementId: d.id });
  await finishRequirements(ctx, { ids: [c.id, d.id], openTasks: 'done' });
  expect((await db.task.findMany({ where: { id: { in: [tc.id, td.id] } } })).every((t) => t.status === 'done')).toBe(true);
});

it('待收尾匹配关闭任务与活动超时，排除没有任务的空需求', async () => {
  const topic = await createTopic(ctx, { name: '收尾示例' });
  const r = await createRequirement(ctx, { title: '任务已结束', topicId: topic.id });
  const t = await createTask(ctx, { title: '收尾任务', requirementId: r.id });
  await updateTask(ctx, { id: t.id, status: 'cancelled' });
  const stale = await createRequirement(ctx, { title: '长期无活动', topicId: topic.id, status: 'in_progress' });
  const empty = await createRequirement(ctx, { title: '无任务', topicId: topic.id });
  const ready = await createRequirement(ctx, { title: '上线前无活动', topicId: topic.id, status: 'ready' });
  const rolling = await createRequirement(ctx, { title: '灰度中无活动', topicId: topic.id, status: 'rolling_out' });
  await db.requirement.update({ where: { id: stale.id }, data: { lastActivityAt: new Date(Date.now() - 15 * 86400000) } });
  await db.requirement.updateMany({ where: { id: { in: [ready.id, rolling.id] } }, data: { lastActivityAt: new Date(Date.now() - 8 * 86400000) } });
  const candidates = await listCleanupCandidates(ctx, { topicId: topic.id });
  expect(candidates.find((x) => x.requirement.id === r.id)?.reasons).toContain('任务已全部完成或取消');
  expect(candidates.find((x) => x.requirement.id === stale.id)?.reasons).toContain('进行中超过 14 天无活动');
  expect(candidates.find((x) => x.requirement.id === ready.id)?.reasons).toContain('待上线或灰度中超过 7 天无活动');
  expect(candidates.find((x) => x.requirement.id === rolling.id)?.reasons).toContain('待上线或灰度中超过 7 天无活动');
  expect(candidates.map((x) => x.requirement.id)).not.toContain(empty.id);
  const notices = await db.comment.findMany({ where: { nodeId: r.id, body: '任务已全部完成，是否完成该需求？' } });
  expect(notices).toHaveLength(1);
  await updateTask(ctx, { id: t.id, status: 'cancelled' });
  expect(await db.comment.count({ where: { nodeId: r.id, body: '任务已全部完成，是否完成该需求？' } })).toBe(1);
  await confirmRequirementActive(ctx, r.id);
  expect((await listCleanupCandidates(ctx, { topicId: topic.id })).map((x) => x.requirement.id)).not.toContain(r.id);
});

it('网页直接完成时必须明确处理未完成任务', async () => {
  const r = await createRequirement(ctx, { title: '完成前检查' });
  await createTask(ctx, { title: '未完成任务', requirementId: r.id });
  await expect(updateRequirement(ctx, { id: r.id, status: 'done' })).rejects.toThrow('请指定处理方式');
  expect((await getRequirement(ctx, r.id)).status).not.toBe('done');
  await updateRequirement(ctx, { id: r.id, status: 'done', openTasks: 'cancel' });
  expect((await getRequirement(ctx, r.id)).tasks[0]?.status).toBe('cancelled');
});

it('合并保留需求、子任务及独立任务历史、跳过通知且重复调用幂等', async () => {
  const source = await createTopic(ctx, { name: '来源示例' });
  const target = await createTopic(ctx, { name: '目标示例' });
  const req = await createRequirement(ctx, { title: '移动需求', topicId: source.id });
  const child = await createTask(ctx, { title: '移动子任务', requirementId: req.id });
  const task = await createTask(ctx, { title: '移动独立任务', topicId: source.id });
  await mergeTopics(ctx, { sourceIds: [source.id], targetId: target.id });
  await mergeTopics(ctx, { sourceIds: [source.id], targetId: target.id });
  expect((await getTopic(ctx, source.id)).mergedInto?.id).toBe(target.id);
  expect((await getRequirement(ctx, req.id)).topic?.id).toBe(target.id);
  expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).topicId).toBe(target.id);
  const comments = await db.comment.findMany({ where: { nodeId: req.id, body: { contains: '合并到' } } });
  expect(comments).toHaveLength(1);
  expect((await db.outbox.findFirstOrThrow({ where: { commentId: comments[0]!.id } })).status).toBe('skipped');
  const childComments = await db.comment.findMany({ where: { nodeId: child.id, body: { contains: '合并到' } } });
  expect(childComments).toHaveLength(1);
  expect((await db.outbox.findFirstOrThrow({ where: { commentId: childComments[0]!.id } })).status).toBe('skipped');
});
