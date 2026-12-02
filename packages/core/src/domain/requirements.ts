import { recordedWrite } from './recorded-write.ts';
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
  FinishRequirementsInput,
} from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Actor, Ctx } from './context.ts';
import { invalid, notFound } from './errors.ts';
import { activityRowSelect, requirementActivities } from './business-activity.ts';
import { ChangeSet, createdBy, modifiedBy, recordEvent, touch } from './journal.ts';
import { linkedNodes } from './links.ts';
import {
  findNodeRefs,
  namedTopic,
  resolveOptionalTopic,
  resolveTagsForFilter,
  resolveTagsForWrite,
  resolveUser,
  replaceTags,
  resolveTopic,
} from './refs.ts';
import { cancelTask } from './tasks.ts';
import { legacyMembers, replaceMembers } from './members.ts';
import { tagFilterIds } from './tags.ts';
import {
  iso,
  isoOrNull,
  loadUsers,
  statusHistory,
  requirementSummaryPage,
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

  if (input.blocked !== undefined) where.blocked = input.blocked;
  if (input.query) where.title = { contains: input.query };
  if (input.dueBefore && input.dueAfter && input.dueAfter > input.dueBefore) throw invalid('截止日期筛选的起点不能晚于终点');
  if (input.dueBefore || input.dueAfter) {
    where.dueDate = {
      ...(input.dueBefore ? { lte: input.dueBefore } : {}),
      ...(input.dueAfter ? { gte: input.dueAfter } : {}),
    };
  }
  if (input.createdAfter) where.createdAt = { gte: new Date(input.createdAfter) };

  const idFilters: string[][] = [];
  for (const [ref, duty] of [[input.ownerId, 'owner'], [input.participantId, 'member']] as const) {
    if (!ref) continue;
    const user = await resolveUser(ctx.db, ref);
    const rows = await ctx.db.member.findMany({ where: { nodeType: 'requirement', userId: user.id, duty } });
    idFilters.push(rows.map((r) => r.nodeId));
  }
  if (input.memberId || input.role) {
    const userId = input.memberId ? (await resolveUser(ctx.db, input.memberId)).id : undefined;
    const members = await ctx.db.member.findMany({ where: { nodeType: 'requirement', userId, role: input.role } });
    idFilters.push(members.map((m) => m.nodeId));
  }
  if (input.tags?.length) {
    const tagIds = await resolveTagsForFilter(ctx.db, input.tags);
    idFilters.push(tagIds ? await tagFilterIds(ctx.db, 'requirement', tagIds) : []);
  }
  if (idFilters.length) {
    where.id = { in: idFilters.reduce((acc, ids) => acc.filter((id) => ids.includes(id))) };
  }

  const candidates = await ctx.db.requirement.findMany({ where, select: activityRowSelect });
  const activity = await requirementActivities(ctx.db, candidates);
  return requirementSummaryPage(ctx.db, activity, input.offset ?? 0, input.limit ?? 200);
}

export async function getRequirement(ctx: Ctx, id: string): Promise<RequirementDetail> {
  const row = await ctx.db.requirement.findUnique({ where: { id } });
  if (!row) throw notFound('需求');
  const db = ctx.db;
  const [summary] = await toRequirementSummaries(db, [row]);
  if (!summary) throw notFound('需求');

  const [taskRows, sources, links, history, user] = await Promise.all([
    db.task.findMany({ where: { requirementId: id }, orderBy: { createdAt: 'asc' } }),
    db.requirementSourceIdea.findMany({ where: { requirementId: id } }),
    linkedNodes(db, { type: 'requirement', id }),
    statusHistory(db, 'requirement', row),
    loadUsers(db, [row.createdById]),
  ]);
  const evidence = await db.comment.findMany({ where: { nodeType: 'requirement', nodeId: id, retracted: false, OR: [{ clientName: 'history-intake' }, { clientName: '历史导入' }] }, orderBy: { createdAt: 'asc' } });
  let evidencedHistory: {status: string; at: Date | string; actor_kind: string; verified: number}[] = [];
  try { evidencedHistory = await db.$queryRaw`SELECT h.status, h.at, h.actor_kind, EXISTS(SELECT 1 FROM requirement_activity_evidence e WHERE e.req_id=h.req_id AND e.source_key=h.source_key AND e.event_at=h.at) AS verified FROM requirement_status_history h WHERE h.req_id = ${id} ORDER BY h.at`; } catch { /* optional migration */ }
  const sourceRefs = await findNodeRefs(db, sources.map((s) => ({ type: 'idea', id: s.ideaId })));
  const openTasks = taskRows.filter((t) => !isTaskClosed(t.status)).length;

  return {
    ...summary,
    // No per-user ACL is available here; never expose raw imported text, IDs or links.
    evidenceSources: evidence.filter(e => e.body).map(() => ({ type: '历史来源', at: null, restricted: true })),
    evidencedHistory: evidencedHistory.map(h => ({ status: h.status, at: h.actor_kind === 'manual' || h.verified ? new Date(h.at).toISOString() : null, actorKind: h.actor_kind })),
    description: row.description,
    participants: summary.members.filter((m) => m.duty === 'member').map((m) => m.user),
    chatId: row.chatId,
    pausedFrom: row.pausedFrom as RequirementStatus | null,
    actualStartAt: isoOrNull(row.actualStartAt),
    actualDoneAt: isoOrNull(row.actualDoneAt),
    sourceIdeas: sources.flatMap((s) => sourceRefs.get(`idea:${s.ideaId}`) ?? []),
    links,
    tasks: await toTaskSummaries(db, taskRows),
    openTasksAfterShipping: REQUIREMENT_SHIPPING.includes(summary.status) ? openTasks : 0,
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
  if (input.members !== undefined && (input.ownerId !== undefined || input.participantIds !== undefined)) throw invalid('不能同时提供 members 和旧成员字段，请选择一种方式');
  if (input.plannedStartDate && input.dueDate && input.plannedStartDate > input.dueDate) throw invalid('计划开始日期不能晚于截止日期');
  const id = await recordedWrite(ctx, async (tx) => {
    const topic = await resolveOptionalTopic(tx, input.topicId);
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
        chatId: input.chatId ?? null,
        plannedStartDate: input.plannedStartDate ?? null,
        dueDate: input.dueDate ?? null,
        actualStartAt: status === 'in_progress' ? now : null,
        actualDoneAt: status === 'done' ? now : null,
        ...createdBy(ctx.actor),
      },
    });
    await replaceMembers(tx, 'requirement', requirement.id, input.members ?? [
      ...(input.ownerId ? [{ user: input.ownerId, duty: 'owner' as const }] : []),
      ...(input.participantIds ?? []).map((user) => ({ user, duty: 'member' as const })),
    ]);
    if (input.tags?.length) {
      await replaceTags(tx, 'requirement', requirement.id, await resolveTagsForWrite(tx, ctx.actor, input.tags));
    }
    for (const ideaId of input.sourceIdeaIds ?? []) {
      const idea = await tx.idea.findUnique({ where: { id: ideaId } });
      if (!idea) throw notFound('来源想法');
      await tx.requirementSourceIdea.create({ data: { requirementId: requirement.id, ideaId } });
    }
    await recordEvent(tx, ctx.actor, { type: 'requirement', id: requirement.id }, { kind: 'created' });
    await touch(tx, 'requirement', requirement.id, now, ctx.actor);
    return requirement.id;
  });
  return getRequirement(ctx, id);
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
  if (input.members !== undefined && (input.ownerId !== undefined || input.participantIds !== undefined)) throw invalid('不能同时提供 members 和旧成员字段，请选择一种方式');
  await ctx.db.$transaction(async (tx) => {
    const current = await tx.requirement.findUnique({ where: { id: input.id } });
    if (!current) throw notFound('需求');
    const start = input.plannedStartDate === undefined ? current.plannedStartDate : input.plannedStartDate;
    const due = input.dueDate === undefined ? current.dueDate : input.dueDate;
    if ((input.plannedStartDate !== undefined || input.dueDate !== undefined) && start && due && start > due) throw invalid('计划开始日期不能晚于截止日期');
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
    const memberDiff = input.members !== undefined
      ? await replaceMembers(tx, 'requirement', current.id, input.members)
      : await legacyMembers(tx, 'requirement', current.id, {
          ...(input.ownerId !== undefined ? { owner: input.ownerId ? [input.ownerId] : [] } : {}),
          ...(input.participantIds !== undefined ? { member: input.participantIds } : {}),
        });
    if (memberDiff) changes.add('members', memberDiff.from, memberDiff.to);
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
      if (input.status === 'done') {
        const open = await tx.task.findMany({ where: { requirementId: current.id, status: { notIn: [...TASK_CLOSED] } } });
        if (open.length && !input.openTasks && ctx.actor.via !== 'agent') throw invalid(`还有 ${open.length} 个任务未完成，请指定处理方式`);
        if (input.openTasks && input.openTasks !== 'keep') for (const task of open) {
          const status = input.openTasks === 'done' ? 'done' : 'cancelled';
          await tx.task.update({ where: { id: task.id }, data: { status, actualDoneAt: status === 'done' ? now : null, ...modifiedBy(ctx.actor, now) } });
          await recordEvent(tx, ctx.actor, { type: 'task', id: task.id }, {
            kind: 'changed', changes: [{ field: 'status', from: task.status, to: status }],
          }, { skipNotification: true });
        }
      }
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
      cancelled ? { body: input.reason } : {},
    );
    if (cancelled) await cancelOpenTasks(tx, ctx.actor, current.id, input.cancelTaskIds);
    await touch(tx, 'requirement', current.id, now, ctx.actor);
    if (changes.has('topic') && current.topicId) await touch(tx, 'topic', current.topicId, now, ctx.actor);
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

/** 一次事务完成一批需求，避免其中一个引用无效时发生部分更新。 */
export async function finishRequirements(ctx: Ctx, input: FinishRequirementsInput) {
  const result = await ctx.db.$transaction(async (tx) => {
    const rows: Requirement[] = [];
    for (const ref of [...new Set(input.ids)]) {
      let row = await tx.requirement.findUnique({ where: { id: ref } });
      if (!row) {
        const matches = await tx.requirement.findMany({ where: { title: ref } });
        if (matches.length !== 1) throw invalid(`需求标题无法唯一匹配：${ref}`);
        row = matches[0]!;
      }
      if (!rows.some((r) => r.id === row!.id)) rows.push(row);
    }
    const kept: { id: string; title: string; openTasks: number }[] = [];
    const now = new Date();
    for (const row of rows) {
      const tasks = await tx.task.findMany({ where: { requirementId: row.id, status: { notIn: [...TASK_CLOSED] } } });
      if (input.openTasks === 'keep' && tasks.length) kept.push({ id: row.id, title: row.title, openTasks: tasks.length });
      if (input.openTasks !== 'keep') for (const task of tasks) {
        const status = input.openTasks === 'done' ? 'done' : 'cancelled';
        await tx.task.update({ where: { id: task.id }, data: { status, actualDoneAt: status === 'done' ? now : null, ...modifiedBy(ctx.actor, now) } });
        await recordEvent(tx, ctx.actor, { type: 'task', id: task.id }, {
          kind: 'changed', changes: [{ field: 'status', from: task.status, to: status }],
          ...(input.reason ? { reason: input.reason } : {}),
        }, { skipNotification: true });
      }
      if (row.status !== 'done') {
        await tx.requirement.update({ where: { id: row.id }, data: { ...statusSideEffects(row, 'done', now), ...modifiedBy(ctx.actor, now) } });
        await recordEvent(tx, ctx.actor, { type: 'requirement', id: row.id }, { kind: 'changed', changes: [{ field: 'status', from: row.status, to: 'done' }], ...(input.reason ? { reason: input.reason } : {}) });
        await touch(tx, 'requirement', row.id, now, ctx.actor);
      }
    }
    return { ids: rows.map((r) => r.id), kept };
  });
  return { requirements: await Promise.all(result.ids.map((id) => getRequirement(ctx, id))), keptOpenTasks: result.kept, ...(result.kept.length ? { warning: '部分需求仍有未完成任务' } : {}) };
}

/** 只返回可执行的收尾线索；至少有一个任务才匹配“任务全部关闭”。 */
export async function listCleanupCandidates(ctx: Ctx, input: { topicId?: string } = {}) {
  const topicId = input.topicId ? (await resolveTopic(ctx.db, input.topicId)).id : undefined;
  const rows = await ctx.db.requirement.findMany({ where: { topicId, status: { notIn: [...REQUIREMENT_CLOSED] } }, orderBy: { lastActivityAt: 'asc' } });
  const tasks = await ctx.db.task.findMany({ where: { requirementId: { in: rows.map((r) => r.id) } }, select: { requirementId: true, status: true } });
  const now = Date.now();
  const confirmations = await ctx.db.comment.findMany({ where: { nodeType: 'requirement', nodeId: { in: rows.map((r) => r.id) }, kind: 'system', body: '确认仍在进行', createdAt: { gte: new Date(now - 14 * 86400000) } }, select: { nodeId: true } });
  const deferred = new Set(confirmations.map((c) => c.nodeId));
  const summaries = await toRequirementSummaries(ctx.db, rows);
  return rows.flatMap((row, i) => {
    if (deferred.has(row.id)) return [];
    const own = tasks.filter((t) => t.requirementId === row.id);
    const reasons: string[] = [];
    if (own.length && own.every((t) => isTaskClosed(t.status))) reasons.push('任务已全部完成或取消');
    const idle = now - row.lastActivityAt.getTime();
    if (['ready', 'rolling_out'].includes(row.status) && idle > 7 * 86400000) reasons.push('待上线或灰度中超过 7 天无活动');
    if (row.status === 'in_progress' && idle > 14 * 86400000) reasons.push('进行中超过 14 天无活动');
    return reasons.length ? [{ requirement: summaries[i]!, reasons }] : [];
  });
}

export async function confirmRequirementActive(ctx: Ctx, id: string) {
  await ctx.db.$transaction(async (tx) => {
    const row = await tx.requirement.findUnique({ where: { id } });
    if (!row) throw notFound('需求');
    if (REQUIREMENT_CLOSED.includes(row.status as RequirementStatus)) throw invalid('已关闭的需求不能确认仍在进行');
    await recordEvent(tx, ctx.actor, { type: 'requirement', id }, { kind: 'changed', changes: [] }, { body: '确认仍在进行' });
    await touch(tx, 'requirement', id, undefined, ctx.actor);
  });
  return getRequirement(ctx, id);
}
