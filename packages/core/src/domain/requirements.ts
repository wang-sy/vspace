import type { Prisma, Requirement } from '@prisma/client';
import type { RequirementDetail, RequirementSummary } from '../contracts/dto.ts';
import {
  REQUIREMENT_CLOSED,
  REQUIREMENT_SHIPPING,
  TASK_CLOSED,
  isTaskClosed,
  type RequirementStatus,
  type Via,
} from '../contracts/enums.ts';
import type {
  CreateRequirementInput,
  ListRequirementsInput,
  UpdateRequirementInput,
} from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Actor, Ctx } from './context.ts';
import { invalid, notFound } from './errors.ts';
import { ChangeSet, createdBy, modifiedBy, recordEvent, touch } from './journal.ts';
import { linkedNodes } from './links.ts';
import {
  findNodeRefs,
  namedTopic,
  namedUser,
  namedUsers,
  resolveOptionalTopic,
  resolveOptionalUser,
  resolveTagsForFilter,
  resolveTagsForWrite,
  resolveUser,
  replaceTags,
  resolveTopic,
} from './refs.ts';
import { cancelTask } from './tasks.ts';
import { tagFilterIds } from './tags.ts';
import {
  iso,
  isoOrNull,
  loadUsers,
  statusHistory,
  toComments,
  toRequirementSummaries,
  toTaskSummaries,
} from './views.ts';

export async function listRequirements(
  ctx: Ctx,
  input: ListRequirementsInput = {},
): Promise<RequirementSummary[]> {
  const where: Prisma.RequirementWhereInput = {};
  if (input.topicId === 'none') where.topicId = null;
  else if (input.topicId) where.topicId = (await resolveTopic(ctx.db, input.topicId)).id;
  if (input.status?.length) where.status = { in: input.status };
  else if (!input.includeClosed) where.status = { notIn: [...REQUIREMENT_CLOSED] };
  if (input.type?.length) where.type = { in: input.type };
  if (input.priority?.length) where.priority = { in: input.priority };
  if (input.ownerId) where.ownerId = (await resolveUser(ctx.db, input.ownerId)).id;
  if (input.blocked !== undefined) where.blocked = input.blocked;
  if (input.query) where.title = { contains: input.query };
  if (input.dueBefore || input.dueAfter) {
    where.dueDate = {
      ...(input.dueBefore ? { lte: input.dueBefore } : {}),
      ...(input.dueAfter ? { gte: input.dueAfter } : {}),
    };
  }
  if (input.createdAfter) where.createdAt = { gte: new Date(input.createdAfter) };

  const idFilters: string[][] = [];
  if (input.participantId) {
    const user = await resolveUser(ctx.db, input.participantId);
    const rows = await ctx.db.requirementParticipant.findMany({ where: { userId: user.id } });
    idFilters.push(rows.map((r) => r.requirementId));
  }
  if (input.tags?.length) {
    const tagIds = await resolveTagsForFilter(ctx.db, input.tags);
    idFilters.push(tagIds ? await tagFilterIds(ctx.db, 'requirement', tagIds) : []);
  }
  if (idFilters.length) {
    where.id = { in: idFilters.reduce((acc, ids) => acc.filter((id) => ids.includes(id))) };
  }

  const rows = await ctx.db.requirement.findMany({
    where,
    orderBy: [{ lastActivityAt: 'desc' }],
    take: input.limit ?? 200,
  });
  return toRequirementSummaries(ctx.db, rows);
}

export async function getRequirement(ctx: Ctx, id: string): Promise<RequirementDetail> {
  const row = await ctx.db.requirement.findUnique({ where: { id } });
  if (!row) throw notFound('需求');
  const db = ctx.db;
  const [summary] = await toRequirementSummaries(db, [row]);
  if (!summary) throw notFound('需求');

  const [taskRows, participants, sources, links, history, user] = await Promise.all([
    db.task.findMany({ where: { requirementId: id }, orderBy: { createdAt: 'asc' } }),
    db.requirementParticipant.findMany({ where: { requirementId: id } }),
    db.requirementSourceIdea.findMany({ where: { requirementId: id } }),
    linkedNodes(db, { type: 'requirement', id }),
    statusHistory(db, 'requirement', row),
    loadUsers(db, [row.createdById]),
  ]);
  const participantUsers = await loadUsers(db, participants.map((p) => p.userId));
  const sourceRefs = await findNodeRefs(db, sources.map((s) => ({ type: 'idea', id: s.ideaId })));
  const decisionRows = await db.comment.findMany({
    where: {
      isDecision: true,
      supersededBy: null,
      retracted: false,
      OR: [
        { nodeType: 'requirement', nodeId: id },
        { nodeType: 'task', nodeId: { in: taskRows.map((t) => t.id) } },
      ],
    },
    orderBy: { decidedAt: 'desc' },
  });
  const openTasks = taskRows.filter((t) => !isTaskClosed(t.status)).length;

  return {
    ...summary,
    description: row.description,
    participants: participants.flatMap((p) => participantUsers(p.userId) ?? []),
    chatId: row.chatId,
    pausedFrom: row.pausedFrom as RequirementStatus | null,
    actualStartAt: isoOrNull(row.actualStartAt),
    actualDoneAt: isoOrNull(row.actualDoneAt),
    sourceIdeas: sources.flatMap((s) => sourceRefs.get(`idea:${s.ideaId}`) ?? []),
    links,
    tasks: await toTaskSummaries(db, taskRows),
    openTasksAfterShipping: REQUIREMENT_SHIPPING.includes(summary.status) ? openTasks : 0,
    decisions: await toComments(db, decisionRows),
    statusHistory: history,
    createdBy: user(row.createdById),
    createdVia: row.createdVia as Via,
    updatedAt: iso(row.updatedAt),
  };
}

export async function createRequirement(
  ctx: Ctx,
  input: CreateRequirementInput,
): Promise<RequirementDetail> {
  const id = await ctx.db.$transaction(async (tx) => {
    const [topic, owner] = await Promise.all([
      resolveOptionalTopic(tx, input.topicId),
      resolveOptionalUser(tx, input.ownerId),
    ]);
    const status = input.status ?? 'backlog';
    const now = new Date();
    const requirement = await tx.requirement.create({
      data: {
        title: input.title,
        description: input.description ?? '',
        topicId: topic?.id ?? null,
        type: input.type ?? 'product',
        priority: input.priority ?? 'P2',
        status,
        ownerId: owner?.id ?? null,
        chatId: input.chatId ?? null,
        plannedStartDate: input.plannedStartDate ?? null,
        dueDate: input.dueDate ?? null,
        actualStartAt: status === 'in_progress' ? now : null,
        actualDoneAt: status === 'done' ? now : null,
        ...createdBy(ctx.actor),
      },
    });
    await setParticipants(tx, requirement.id, input.participantIds ?? []);
    if (input.tags?.length) {
      await replaceTags(tx, 'requirement', requirement.id, await resolveTagsForWrite(tx, ctx.actor, input.tags));
    }
    for (const ideaId of input.sourceIdeaIds ?? []) {
      const idea = await tx.idea.findUnique({ where: { id: ideaId } });
      if (!idea) throw notFound('来源想法');
      await tx.requirementSourceIdea.create({ data: { requirementId: requirement.id, ideaId } });
    }
    await recordEvent(tx, ctx.actor, { type: 'requirement', id: requirement.id }, { kind: 'created' });
    if (topic) await touch(tx, 'topic', topic.id);
    return requirement.id;
  });
  return getRequirement(ctx, id);
}

async function setParticipants(tx: Tx, requirementId: string, refs: string[]) {
  const ids: string[] = [];
  for (const ref of refs) {
    const user = await resolveUser(tx, ref);
    if (!ids.includes(user.id)) ids.push(user.id);
  }
  await tx.requirementParticipant.deleteMany({ where: { requirementId } });
  if (ids.length) {
    await tx.requirementParticipant.createMany({
      data: ids.map((userId) => ({ requirementId, userId })),
    });
  }
  return ids;
}

/** 状态变化附带的字段：实际开始、实际完成、暂停前状态。 */
export function statusSideEffects(
  current: Requirement,
  to: RequirementStatus,
  at: Date,
): Prisma.RequirementUncheckedUpdateInput {
  return {
    status: to,
    actualStartAt: to === 'in_progress' && !current.actualStartAt ? at : undefined,
    actualDoneAt: to === 'done' ? at : current.status === 'done' ? null : undefined,
    pausedFrom: to === 'paused' ? current.status : null,
  };
}

export async function updateRequirement(
  ctx: Ctx,
  input: UpdateRequirementInput,
): Promise<RequirementDetail> {
  await ctx.db.$transaction(async (tx) => {
    const current = await tx.requirement.findUnique({ where: { id: input.id } });
    if (!current) throw notFound('需求');
    const now = new Date();
    const changes = new ChangeSet();
    const data: Prisma.RequirementUncheckedUpdateInput = {};

    if (input.title !== undefined) {
      changes.add('title', current.title, input.title);
      data.title = input.title;
    }
    if (input.description !== undefined) {
      changes.add('description', current.description, input.description);
      data.description = input.description;
    }
    if (input.type !== undefined) {
      changes.add('type', current.type, input.type);
      data.type = input.type;
    }
    if (input.priority !== undefined) {
      changes.add('priority', current.priority, input.priority);
      data.priority = input.priority;
    }
    if (input.chatId !== undefined) {
      changes.add('chatId', current.chatId, input.chatId);
      data.chatId = input.chatId;
    }
    if (input.topicId !== undefined) {
      const topic = await resolveOptionalTopic(tx, input.topicId);
      changes.add('topic', await namedTopic(tx, current.topicId), topic);
      data.topicId = topic?.id ?? null;
    }
    if (input.ownerId !== undefined) {
      const owner = await resolveOptionalUser(tx, input.ownerId);
      changes.add('owner', await namedUser(tx, current.ownerId), owner);
      data.ownerId = owner?.id ?? null;
    }
    if (input.participantIds !== undefined) {
      const before = await tx.requirementParticipant.findMany({ where: { requirementId: current.id } });
      const after = await setParticipants(tx, current.id, input.participantIds);
      changes.add(
        'participants',
        await namedUsers(tx, before.map((p) => p.userId)),
        await namedUsers(tx, after),
      );
    }
    if (input.tags !== undefined) {
      const tags = await resolveTagsForWrite(tx, ctx.actor, input.tags);
      const diff = await replaceTags(tx, 'requirement', current.id, tags);
      if (diff) changes.add('tags', diff.from, diff.to);
    }
    if (input.plannedStartDate !== undefined) {
      changes.add('plannedStartDate', current.plannedStartDate, input.plannedStartDate);
      data.plannedStartDate = input.plannedStartDate;
    }
    if (input.dueDate !== undefined) {
      changes.add('dueDate', current.dueDate, input.dueDate);
      data.dueDate = input.dueDate;
      if (current.dueDate && input.dueDate && input.dueDate > current.dueDate) {
        data.delayCount = current.delayCount + 1;
      }
    }
    if (input.blocked !== undefined) {
      Object.assign(data, applyBlocked(changes, current, input.blocked, input.blockedReason, now));
    } else if (input.blockedReason !== undefined && current.blocked) {
      changes.add('blocked', current.blockedReason, input.blockedReason);
      data.blockedReason = input.blockedReason;
    }

    let cancelled = false;
    if (input.status !== undefined && input.status !== current.status) {
      if ((input.status === 'paused' || input.status === 'cancelled') && !input.reason?.trim()) {
        throw invalid(input.status === 'paused' ? '暂停需求需要写明原因' : '取消需求需要写明原因');
      }
      changes.add('status', current.status, input.status);
      Object.assign(data, statusSideEffects(current, input.status, now));
      cancelled = input.status === 'cancelled';
    }

    if (changes.empty) return;
    await tx.requirement.update({ where: { id: current.id }, data: { ...data, ...modifiedBy(ctx.actor, now) } });
    await recordEvent(
      tx,
      ctx.actor,
      { type: 'requirement', id: current.id },
      { kind: 'changed', changes: changes.changes, ...(input.reason ? { reason: input.reason } : {}) },
      cancelled ? { body: input.reason, decision: true } : {},
    );
    if (cancelled) await cancelOpenTasks(tx, ctx.actor, current.id, input.cancelTaskIds);
    await touch(tx, 'requirement', current.id, now);
    if (changes.has('topic') && current.topicId) await touch(tx, 'topic', current.topicId, now);
  });
  return getRequirement(ctx, input.id);
}

/** 阻塞标记的变化记成 blocked 字段：值是阻塞原因，解除时为 null。 */
export function applyBlocked(
  changes: ChangeSet,
  current: { blocked: boolean; blockedReason: string | null },
  blocked: boolean,
  reason: string | undefined,
  at: Date,
): { blocked?: boolean; blockedReason?: string | null; blockedAt?: Date | null } {
  const data: { blocked?: boolean; blockedReason?: string | null; blockedAt?: Date | null } = {};
  if (blocked && !reason?.trim() && !current.blockedReason) {
    throw invalid('标记阻塞需要写明原因');
  }
  if (blocked) {
    const nextReason = reason?.trim() || current.blockedReason;
    changes.add('blocked', current.blocked ? current.blockedReason : null, nextReason);
    data.blocked = true;
    data.blockedReason = nextReason;
    if (!current.blocked) data.blockedAt = at;
  } else if (current.blocked) {
    changes.add('blocked', current.blockedReason, null);
    data.blocked = false;
    data.blockedReason = null;
    data.blockedAt = null;
  }
  return data;
}

async function cancelOpenTasks(tx: Tx, actor: Actor, requirementId: string, only?: string[]) {
  const open = await tx.task.findMany({
    where: { requirementId, status: { notIn: [...TASK_CLOSED] } },
  });
  for (const task of open) {
    if (only && !only.includes(task.id)) continue;
    await cancelTask(tx, actor, task, '所属需求已取消');
  }
}
