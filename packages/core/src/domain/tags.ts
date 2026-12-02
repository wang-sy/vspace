import { recordedWrite } from './recorded-write.ts';
import type { Tag as TagRow } from '@prisma/client';
import type { Tag, TagEventView, TaggedItems } from '../contracts/dto.ts';
import {
  IDEA_CLOSED,
  REQUIREMENT_CLOSED,
  TASK_CLOSED,
  type NodeType,
} from '../contracts/enums.ts';
import type {
  CreateTagInput,
  ListByTagsInput,
  ListTagsInput,
  MergeTagsInput,
  UpdateTagInput,
} from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Ctx } from './context.ts';
import { DomainError, invalid, notFound } from './errors.ts';
import { findTag, resolveTagsForFilter } from './refs.ts';
import { iso, loadUsers, toIdeaSummaries, toRequirementSummaries, toTaskSummaries } from './views.ts';

/** 同时带有全部给定标签的节点 ID。 */
export async function tagFilterIds(tx: Tx, nodeType: NodeType, tagIds: string[]): Promise<string[]> {
  const rows = await tx.tagAssignment.findMany({ where: { nodeType, tagId: { in: tagIds } } });
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.nodeId, (counts.get(row.nodeId) ?? 0) + 1);
  return [...counts].filter(([, n]) => n === tagIds.length).map(([id]) => id);
}

async function toTags(tx: Tx, rows: TagRow[]): Promise<Tag[]> {
  const ids = rows.map((t) => t.id);
  const [usage, user, targets] = await Promise.all([
    tx.tagAssignment.groupBy({ by: ['tagId'], where: { tagId: { in: ids } }, _count: { _all: true } }),
    loadUsers(tx, rows.map((t) => t.createdById)),
    tx.tag.findMany({
      where: { id: { in: rows.flatMap((t) => (t.mergedIntoId ? [t.mergedIntoId] : [])) } },
      select: { id: true, name: true, color: true },
    }),
  ]);
  const usageOf = new Map(usage.map((u) => [u.tagId, u._count._all]));
  const targetOf = new Map(targets.map((t) => [t.id, t]));
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    color: t.color,
    description: t.description,
    archived: t.archived,
    mergedInto: t.mergedIntoId ? (targetOf.get(t.mergedIntoId) ?? null) : null,
    usage: usageOf.get(t.id) ?? 0,
    createdBy: user(t.createdById),
    createdAt: iso(t.createdAt),
  }));
}

export async function listTags(ctx: Ctx, input: ListTagsInput = {}): Promise<Tag[]> {
  const rows = await ctx.db.tag.findMany({
    where: {
      ...(input.includeArchived ? {} : { archived: false }),
      ...(input.query ? { name: { contains: input.query } } : {}),
    },
  });
  const tags = await toTags(ctx.db, rows);
  return tags.sort((a, b) => b.usage - a.usage || a.name.localeCompare(b.name, 'zh-CN'));
}

async function getTag(tx: Tx, id: string): Promise<Tag> {
  const row = await tx.tag.findUnique({ where: { id } });
  if (!row) throw notFound('标签');
  const [tag] = await toTags(tx, [row]);
  if (!tag) throw notFound('标签');
  return tag;
}

async function logTagEvent(
  tx: Tx,
  ctx: Ctx,
  tagId: string,
  kind: TagEventView['kind'],
  data: Record<string, string | null>,
) {
  await tx.tagEvent.create({
    data: { tagId, kind, data: JSON.stringify(data), actorId: ctx.actor.userId },
  });
}

export async function createTag(ctx: Ctx, input: CreateTagInput): Promise<Tag> {
  const id = await recordedWrite(ctx, async (tx) => {
    if (await tx.tag.findUnique({ where: { name: input.name } })) {
      throw new DomainError('conflict', `标签"${input.name}"已存在`);
    }
    const tag = await tx.tag.create({
      data: {
        name: input.name,
        color: input.color ?? null,
        description: input.description ?? '',
        createdById: ctx.actor.userId,
      },
    });
    await logTagEvent(tx, ctx, tag.id, 'created', { name: tag.name });
    return tag.id;
  });
  return getTag(ctx.db, id);
}

export async function updateTag(ctx: Ctx, input: UpdateTagInput): Promise<Tag> {
  return ctx.db.$transaction(async (tx) => {
    const current = await tx.tag.findUnique({ where: { id: input.id } });
    if (!current) throw notFound('标签');
    if (input.name !== undefined && input.name !== current.name) {
      const clash = await tx.tag.findUnique({ where: { name: input.name } });
      if (clash) throw new DomainError('conflict', `标签"${input.name}"已存在，可以改用合并`);
      await logTagEvent(tx, ctx, current.id, 'renamed', { from: current.name, to: input.name });
    }
    const colorChanged = input.color !== undefined && input.color !== current.color;
    const descriptionChanged =
      input.description !== undefined && input.description !== current.description;
    if (colorChanged || descriptionChanged) {
      await logTagEvent(tx, ctx, current.id, 'updated', {
        color: input.color ?? current.color,
        description: input.description ?? current.description,
      });
    }
    if (input.archived !== undefined && input.archived !== current.archived) {
      await logTagEvent(tx, ctx, current.id, input.archived ? 'archived' : 'restored', {});
    }
    await tx.tag.update({
      where: { id: current.id },
      data: {
        name: input.name,
        color: input.color,
        description: input.description,
        archived: input.archived,
        updatedAt: new Date(),
      },
    });
    return getTag(tx, current.id);
  });
}

/** 把 source 合并进 target：内容全部改打 target，source 归档并记录合并去向。 */
export async function mergeTags(ctx: Ctx, input: MergeTagsInput): Promise<Tag> {
  if (input.sourceId === input.targetId) throw invalid('不能把标签合并到自己');
  return ctx.db.$transaction(async (tx) => {
    const [source, target] = await Promise.all([
      tx.tag.findUnique({ where: { id: input.sourceId } }),
      tx.tag.findUnique({ where: { id: input.targetId } }),
    ]);
    if (!source || !target) throw notFound('标签');
    if (target.mergedIntoId) throw invalid(`"${target.name}"已被合并，请选择它的合并目标`);
    const assignments = await tx.tagAssignment.findMany({ where: { tagId: source.id } });
    for (const a of assignments) {
      await tx.tagAssignment.upsert({
        where: { tagId_nodeType_nodeId: { tagId: target.id, nodeType: a.nodeType, nodeId: a.nodeId } },
        create: { tagId: target.id, nodeType: a.nodeType, nodeId: a.nodeId },
        update: {},
      });
    }
    await tx.tagAssignment.deleteMany({ where: { tagId: source.id } });
    await tx.tag.update({
      where: { id: source.id },
      data: { archived: true, mergedIntoId: target.id, updatedAt: new Date() },
    });
    await logTagEvent(tx, ctx, source.id, 'merged', { into: target.name, intoId: target.id });
    await logTagEvent(tx, ctx, target.id, 'merged', { from: source.name, fromId: source.id });
    return getTag(tx, target.id);
  });
}

export async function tagHistory(ctx: Ctx, ref: string): Promise<TagEventView[]> {
  const tag = await findTag(ctx.db, ref);
  if (!tag) throw notFound('标签');
  const rows = await ctx.db.tagEvent.findMany({
    where: { tagId: { in: [tag.id, ref] } },
    orderBy: { createdAt: 'desc' },
  });
  const user = await loadUsers(ctx.db, rows.map((r) => r.actorId));
  return rows.map((r) => ({
    kind: r.kind as TagEventView['kind'],
    data: JSON.parse(r.data) as Record<string, string | null>,
    actor: user(r.actorId),
    createdAt: iso(r.createdAt),
  }));
}

/** 按标签查所有内容：同时带有全部给定标签的想法、需求和任务。 */
export async function listByTags(ctx: Ctx, input: ListByTagsInput): Promise<TaggedItems> {
  const db = ctx.db;
  const tagIds = await resolveTagsForFilter(db, input.tags);
  if (!tagIds) return { tags: [], ideas: [], requirements: [], tasks: [] };
  const open = !input.includeClosed;
  const [ideaIds, requirementIds, taskIds, tagRows] = await Promise.all([
    tagFilterIds(db, 'idea', tagIds),
    tagFilterIds(db, 'requirement', tagIds),
    tagFilterIds(db, 'task', tagIds),
    db.tag.findMany({ where: { id: { in: tagIds } } }),
  ]);
  const [ideas, requirements, tasks] = await Promise.all([
    db.idea.findMany({
      where: { id: { in: ideaIds }, ...(open ? { status: { notIn: [...IDEA_CLOSED] } } : {}) },
      orderBy: { lastActivityAt: 'desc' },
    }),
    db.requirement.findMany({
      where: {
        id: { in: requirementIds },
        ...(open ? { status: { notIn: [...REQUIREMENT_CLOSED] } } : {}),
      },
      orderBy: { lastActivityAt: 'desc' },
    }),
    db.task.findMany({
      where: { id: { in: taskIds }, ...(open ? { status: { notIn: [...TASK_CLOSED] } } : {}) },
      orderBy: { lastActivityAt: 'desc' },
    }),
  ]);
  return {
    tags: await toTags(db, tagRows),
    ideas: await toIdeaSummaries(db, ideas),
    requirements: await toRequirementSummaries(db, requirements),
    tasks: await toTaskSummaries(db, tasks),
  };
}
