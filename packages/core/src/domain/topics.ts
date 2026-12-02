import { recordedWrite } from './recorded-write.ts';
import type { Prisma } from '@prisma/client';
import type { Topic } from '../contracts/dto.ts';
import type { CreateTopicInput, UpdateTopicInput } from '../contracts/inputs.ts';
import type { Ctx } from './context.ts';
import { invalid, notFound } from './errors.ts';
import { ChangeSet, createdBy, modifiedBy, recordEvent } from './journal.ts';
import { namedUser, resolveOptionalUser } from './refs.ts';
import { toTopics } from './views.ts';

export async function listTopics(ctx: Ctx, input: { includeArchived?: boolean } = {}) {
  const rows = await ctx.db.topic.findMany({
    where: input.includeArchived ? {} : { archived: false },
    orderBy: [{ archived: 'asc' }, { createdAt: 'asc' }],
  });
  return toTopics(ctx.db, rows);
}

export async function getTopic(ctx: Ctx, id: string): Promise<Topic> {
  const row = await ctx.db.topic.findUnique({ where: { id } });
  if (!row) throw notFound('Topic');
  const [topic] = await toTopics(ctx.db, [row]);
  if (!topic) throw notFound('Topic');
  return topic;
}

export async function previewTopicMerge(ctx: Ctx, id: string) {
  if (!await ctx.db.topic.findUnique({ where: { id }, select: { id: true } })) throw notFound('来源 Topic');
  const requirements = await ctx.db.requirement.findMany({ where: { topicId: id }, select: { id: true } });
  const [independentTasks, childTasks] = await Promise.all([
    ctx.db.task.count({ where: { topicId: id, requirementId: null } }),
    ctx.db.task.count({ where: { requirementId: { in: requirements.map(r => r.id) } } }),
  ]);
  return { requirements: requirements.length, independentTasks, childTasks };
}

export async function createTopic(ctx: Ctx, input: CreateTopicInput): Promise<Topic> {
  const id = await recordedWrite(ctx, async (tx) => {
    const owner = await resolveOptionalUser(tx, input.ownerId);
    const topic = await tx.topic.create({
      data: {
        name: input.name,
        description: input.description ?? '',
        ownerId: owner?.id ?? null,
        chatId: input.chatId ?? null,
        ...createdBy(ctx.actor),
      },
    });
    await recordEvent(tx, ctx.actor, { type: 'topic', id: topic.id }, { kind: 'created' });
    return topic.id;
  });
  return getTopic(ctx, id);
}

export async function updateTopic(ctx: Ctx, input: UpdateTopicInput): Promise<Topic> {
  await ctx.db.$transaction(async (tx) => {
    const current = await tx.topic.findUnique({ where: { id: input.id } });
    if (!current) throw notFound('Topic');
    const changes = new ChangeSet();
    const data: Prisma.TopicUncheckedUpdateInput = {};

    if (input.name !== undefined) {
      changes.add('name', current.name, input.name);
      data.name = input.name;
    }
    if (input.description !== undefined) {
      changes.add('description', current.description, input.description);
      data.description = input.description;
    }
    if (input.ownerId !== undefined) {
      const owner = await resolveOptionalUser(tx, input.ownerId);
      changes.add('owner', await namedUser(tx, current.ownerId), owner);
      data.ownerId = owner?.id ?? null;
    }
    if (input.chatId !== undefined) {
      changes.add('chatId', current.chatId, input.chatId);
      data.chatId = input.chatId;
    }
    if (input.archived !== undefined) {
      changes.add('archived', current.archived, input.archived);
      data.archived = input.archived;
    }
    if (changes.empty) return;
    await tx.topic.update({ where: { id: current.id }, data: { ...data, ...modifiedBy(ctx.actor) } });
    await recordEvent(tx, ctx.actor, { type: 'topic', id: current.id }, {
      kind: 'changed',
      changes: changes.changes,
    });
  });
  return getTopic(ctx, input.id);
}

/** 归属 Topic 的需求和独立任务原地迁移；想法模型本身不属于 Topic。 */
export async function mergeTopics(ctx: Ctx, input: { sourceIds: string[]; targetId: string }) {
  await ctx.db.$transaction(async (tx) => {
    const target = await tx.topic.findUnique({ where: { id: input.targetId } });
    if (!target || target.archived) throw invalid('目标 Topic 不存在或已归档');
    const sources = await tx.topic.findMany({ where: { id: { in: [...new Set(input.sourceIds)] } } });
    if (sources.length !== new Set(input.sourceIds).size) throw notFound('来源 Topic');
    if (sources.some((s) => s.id === target.id)) throw invalid('不能将 Topic 合并到自身');
    for (const source of sources) {
      if (source.mergedIntoId === target.id) continue;
      if (source.archived) throw invalid('来源 Topic 已归档或已合并');
      const requirements = await tx.requirement.findMany({ where: { topicId: source.id } });
      const tasks = await tx.task.findMany({ where: { topicId: source.id, requirementId: null } });
      const childTasks = await tx.task.findMany({ where: { requirementId: { in: requirements.map((r) => r.id) } } });
      const now = new Date();
      for (const row of requirements) {
        await tx.requirement.update({ where: { id: row.id }, data: { topicId: target.id, updatedAt: now, updatedById: ctx.actor.userId } });
        await recordEvent(tx, ctx.actor, { type: 'requirement', id: row.id }, { kind: 'changed', changes: [{ field: 'topic', from: { id: source.id, name: source.name }, to: { id: target.id, name: target.name } }] }, { body: `从 ${source.name} 合并到 ${target.name}`, skipNotification: true });
      }
      for (const row of tasks) {
        await tx.task.update({ where: { id: row.id }, data: { topicId: target.id, updatedAt: now, updatedById: ctx.actor.userId } });
        await recordEvent(tx, ctx.actor, { type: 'task', id: row.id }, { kind: 'changed', changes: [{ field: 'topic', from: { id: source.id, name: source.name }, to: { id: target.id, name: target.name } }] }, { body: `从 ${source.name} 合并到 ${target.name}`, skipNotification: true });
      }
      // 子任务通过需求继承 Topic；归属虽无需单独更新，历史仍须记录。
      for (const row of childTasks) {
        await recordEvent(tx, ctx.actor, { type: 'task', id: row.id }, { kind: 'changed', changes: [{ field: 'topic', from: { id: source.id, name: source.name }, to: { id: target.id, name: target.name } }] }, { body: `从 ${source.name} 合并到 ${target.name}`, skipNotification: true });
      }
      await tx.topic.update({ where: { id: source.id }, data: { archived: true, mergedIntoId: target.id, description: `${source.description}${source.description ? '\n' : ''}已合并到 ${target.name}`, ...modifiedBy(ctx.actor, now) } });
      await recordEvent(tx, ctx.actor, { type: 'topic', id: source.id }, { kind: 'changed', changes: [{ field: 'archived', from: false, to: true }] }, { body: `从 ${source.name} 合并到 ${target.name}`, skipNotification: true });
    }
  });
  return getTopic(ctx, input.targetId);
}
