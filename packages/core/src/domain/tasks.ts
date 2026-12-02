import { recordedWrite } from './recorded-write.ts';
import type { Prisma, Task } from '@prisma/client';
import type { TaskDetail, TaskSummary } from '../contracts/dto.ts';
import { TASK_CLOSED, type RequirementStatus, type TaskStatus, type Via } from '../contracts/enums.ts';
import type { CreateTaskInput, ListTasksInput, UpdateTaskInput } from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Actor, Ctx } from './context.ts';
import { invalid, notFound } from './errors.ts';
import { legacyMembers, replaceMembers } from './members.ts';
import { ChangeSet, createdBy, modifiedBy, recordEvent, touch } from './journal.ts';
import { linkedNodes } from './links.ts';
import {
  namedTopic,
  resolveOptionalTopic,
  resolveTagsForFilter,
  resolveTagsForWrite,
  resolveTopic,
  resolveUser,
  replaceTags,
} from './refs.ts';
import { applyBlocked, statusSideEffects } from './requirements.ts';
import { tagFilterIds } from './tags.ts';
import { iso, isoOrNull, loadUsers, statusHistory, toTaskSummaries } from './views.ts';

export async function listTasks(ctx: Ctx, input: ListTasksInput = {}): Promise<TaskSummary[]> {
  const db = ctx.db;
  const and: Prisma.TaskWhereInput[] = [];
  if (!input.includeClosed) {
    const closedParents = await db.requirement.findMany({ where: { status: { in: ['done', 'cancelled'] } }, select: { id: true } });
    and.push({ OR: [{ requirementId: null }, { requirementId: { notIn: closedParents.map((r) => r.id) } }] });
  }
  if (input.requirementId === 'none') and.push({ requirementId: null });
  else if (input.requirementId) and.push({ requirementId: input.requirementId });

  if (input.topicId === 'none') {
    const orphanRequirements = await db.requirement.findMany({
      where: { topicId: null },
      select: { id: true },
    });
    and.push({
      OR: [
        { requirementId: null, topicId: null },
        { requirementId: { in: orphanRequirements.map((r) => r.id) } },
      ],
    });
  } else if (input.topicId) {
    const topic = await resolveTopic(db, input.topicId);
    if (input.directOnly) {
      and.push({ topicId: topic.id, requirementId: null });
    } else {
      const requirements = await db.requirement.findMany({
        where: { topicId: topic.id },
        select: { id: true },
      });
      and.push({
        OR: [
          { topicId: topic.id, requirementId: null },
          { requirementId: { in: requirements.map((r) => r.id) } },
        ],
      });
    }
  }
  for (const [ref, duty] of [[input.assigneeId, 'owner'], [input.reviewerId, 'reviewer']] as const) {
    if (!ref) continue;
    const user = await resolveUser(db, ref);
    const members = await db.member.findMany({ where: { nodeType: 'task', userId: user.id, duty } });
    and.push({ id: { in: members.map((m) => m.nodeId) } });
  }
  if (input.memberId || input.role) {
    const userId = input.memberId ? (await resolveUser(db, input.memberId)).id : undefined;
    const members = await db.member.findMany({ where: { nodeType: 'task', userId, role: input.role } });
    and.push({ id: { in: members.map((m) => m.nodeId) } });
  }
  if (input.status?.length) and.push({ status: { in: input.status } });
  else if (!input.includeClosed) and.push({ status: { notIn: [...TASK_CLOSED] } });
  if (input.type?.length) and.push({ type: { in: input.type } });
  if (input.priority?.length) and.push({ priority: { in: input.priority } });
  if (input.blocked !== undefined) and.push({ blocked: input.blocked });
  if (input.query) and.push({ title: { contains: input.query } });
  if (input.tags?.length) {
    const tagIds = await resolveTagsForFilter(db, input.tags);
    and.push({ id: { in: tagIds ? await tagFilterIds(db, 'task', tagIds) : [] } });
  }
  const rows = await db.task.findMany({
    where: { AND: and },
    orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
    skip: input.offset ?? 0,
    take: input.limit ?? 200,
  });
  return toTaskSummaries(db, rows);
}

export async function getTask(ctx: Ctx, id: string): Promise<TaskDetail> {
  const row = await ctx.db.task.findUnique({ where: { id } });
  if (!row) throw notFound('任务');
  const [summary] = await toTaskSummaries(ctx.db, [row]);
  if (!summary) throw notFound('任务');
  const [links, history, user] = await Promise.all([
    linkedNodes(ctx.db, { type: 'task', id }),
    statusHistory(ctx.db, 'task', row),
    loadUsers(ctx.db, [row.createdById]),
  ]);
  return {
    ...summary,
    chatId: row.chatId,
    description: row.description,
    actualStartAt: isoOrNull(row.actualStartAt),
    actualDoneAt: isoOrNull(row.actualDoneAt),
    links,
    statusHistory: history,
    createdBy: user(row.createdById),
    createdVia: row.createdVia as Via,
    updatedAt: iso(row.updatedAt),
  };
}

function taskStatusFields(current: Pick<Task, 'status' | 'actualStartAt'>, to: TaskStatus, at: Date) {
  return {
    status: to,
    actualStartAt: to === 'in_progress' && !current.actualStartAt ? at : undefined,
    actualDoneAt: to === 'done' ? at : current.status === 'done' ? null : undefined,
  };
}

export async function createTask(ctx: Ctx, input: CreateTaskInput): Promise<TaskDetail> {
  if (input.members !== undefined && (input.assigneeId !== undefined || input.reviewerId !== undefined)) throw invalid('不能同时提供 members 和旧成员字段，请选择一种方式');
  if (input.plannedStartDate && input.dueDate && input.plannedStartDate > input.dueDate) throw invalid('计划开始日期不能晚于截止日期');
  const id = await recordedWrite(ctx, async (tx) => {
    const requirement = input.requirementId
      ? await tx.requirement.findUnique({ where: { id: input.requirementId } })
      : null;
    if (input.requirementId && !requirement) throw notFound('需求');
    const topic = requirement ? null : await resolveOptionalTopic(tx, input.topicId);
    const status = input.status ?? 'todo';
    const now = new Date();
    const task = await tx.task.create({
      data: {
        title: input.title,
        chatId: input.chatId ?? null,
        description: input.description ?? '',
        requirementId: requirement?.id ?? null,
        topicId: topic?.id ?? null,
        type: input.type ?? 'task',
        priority: input.priority ?? 'P2',
        plannedStartDate: input.plannedStartDate ?? null,
        dueDate: input.dueDate ?? null,
        ...taskStatusFields({ status: 'todo', actualStartAt: null }, status, now),
        ...createdBy(ctx.actor),
      },
    });
    await replaceMembers(tx, 'task', task.id, input.members ?? [
      ...(input.assigneeId ? [{ user: input.assigneeId, duty: 'owner' as const }] : []),
      ...(input.reviewerId ? [{ user: input.reviewerId, duty: 'reviewer' as const }] : []),
    ]);
    if (input.tags?.length) {
      await replaceTags(tx, 'task', task.id, await resolveTagsForWrite(tx, ctx.actor, input.tags));
    }
    await recordEvent(tx, ctx.actor, { type: 'task', id: task.id }, { kind: 'created' });
    await touch(tx, 'task', task.id, now, ctx.actor);
    if (requirement && status !== 'todo') await advanceRequirement(tx, ctx.actor, task, 'todo');
    return task.id;
  });
  return getTask(ctx, id);
}

export async function updateTask(ctx: Ctx, input: UpdateTaskInput): Promise<TaskDetail> {
  if (input.members !== undefined && (input.assigneeId !== undefined || input.reviewerId !== undefined)) throw invalid('不能同时提供 members 和旧成员字段，请选择一种方式');
  await ctx.db.$transaction(async (tx) => {
    const current = await tx.task.findUnique({ where: { id: input.id } });
    if (!current) throw notFound('任务');
    const start = input.plannedStartDate === undefined ? current.plannedStartDate : input.plannedStartDate;
    const due = input.dueDate === undefined ? current.dueDate : input.dueDate;
    if (start && due && start > due) throw invalid('计划开始日期不能晚于截止日期');
    const now = new Date();
    const changes = new ChangeSet();
    const data: Prisma.TaskUncheckedUpdateInput = {};

    if (input.chatId !== undefined) {
      changes.add('chatId', current.chatId, input.chatId);
      data.chatId = input.chatId;
    }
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
    const memberDiff = input.members !== undefined
      ? await replaceMembers(tx, 'task', current.id, input.members)
      : await legacyMembers(tx, 'task', current.id, {
          ...(input.assigneeId !== undefined ? { owner: input.assigneeId ? [input.assigneeId] : [] } : {}),
          ...(input.reviewerId !== undefined ? { reviewer: input.reviewerId ? [input.reviewerId] : [] } : {}),
        });
    if (memberDiff) changes.add('members', memberDiff.from, memberDiff.to);
    if (input.plannedStartDate !== undefined) {
      changes.add('plannedStartDate', current.plannedStartDate, input.plannedStartDate);
      data.plannedStartDate = input.plannedStartDate;
    }
    if (input.dueDate !== undefined) {
      changes.add('taskDueDate', current.dueDate, input.dueDate);
      data.dueDate = input.dueDate;
      if (current.dueDate && input.dueDate && input.dueDate > current.dueDate) {
        data.delayCount = current.delayCount + 1;
      }
    }
    if (input.tags !== undefined) {
      const diff = await replaceTags(
        tx,
        'task',
        current.id,
        await resolveTagsForWrite(tx, ctx.actor, input.tags),
      );
      if (diff) changes.add('tags', diff.from, diff.to);
    }
    await applyPlacement(tx, current, input, changes, data);
    if (input.blocked !== undefined) {
      Object.assign(data, applyBlocked(changes, current, input.blocked, input.blockedReason, now));
    }
    const statusChanged = input.status !== undefined && input.status !== current.status;
    if (input.status !== undefined && statusChanged) {
      changes.add('status', current.status, input.status);
      Object.assign(data, taskStatusFields(current, input.status, now));
    }

    if (changes.empty) return;
    const updated = await tx.task.update({
      where: { id: current.id },
      data: { ...data, ...modifiedBy(ctx.actor, now) },
    });
    await recordEvent(tx, ctx.actor, { type: 'task', id: current.id }, {
      kind: 'changed',
      changes: changes.changes,
      ...(input.reason ? { reason: input.reason } : {}),
    });
    await touch(tx, 'task', current.id, now, ctx.actor);
    if (statusChanged && updated.requirementId) {
      await advanceRequirement(tx, ctx.actor, updated, current.status);
      if (!TASK_CLOSED.includes(current.status as typeof TASK_CLOSED[number]) && TASK_CLOSED.includes(updated.status as typeof TASK_CLOSED[number])) {
        const requirement = await tx.requirement.findUnique({ where: { id: updated.requirementId } });
        const remaining = await tx.task.count({ where: { requirementId: updated.requirementId, status: { notIn: [...TASK_CLOSED] } } });
        if (requirement && !['done', 'cancelled'].includes(requirement.status) && remaining === 0) {
          await recordEvent(tx, ctx.actor, { type: 'requirement', id: requirement.id }, { kind: 'changed', changes: [{ field: 'allTasksClosed', from: false, to: true }] }, { automatic: true, body: '任务已全部完成，是否完成该需求？' });
        }
      }
    }
  });
  return getTask(ctx, input.id);
}

/** 挂到需求或 Topic 下：有需求时 Topic 跟随需求，记录实际归属的变化。 */
async function applyPlacement(
  tx: Tx,
  current: Task,
  input: UpdateTaskInput,
  changes: ChangeSet,
  data: Prisma.TaskUncheckedUpdateInput,
) {
  if (input.requirementId === undefined && input.topicId === undefined) return;
  const currentRequirement = current.requirementId
    ? await tx.requirement.findUnique({ where: { id: current.requirementId } })
    : null;
  let requirementId = current.requirementId;
  if (input.requirementId !== undefined) {
    const next = input.requirementId
      ? await tx.requirement.findUnique({ where: { id: input.requirementId } })
      : null;
    if (input.requirementId && !next) throw notFound('需求');
    changes.add(
      'requirement',
      currentRequirement && { id: currentRequirement.id, name: currentRequirement.title },
      next && { id: next.id, name: next.title },
    );
    requirementId = next?.id ?? null;
    data.requirementId = requirementId;
  }
  const effectiveBefore = currentRequirement ? currentRequirement.topicId : current.topicId;
  let topicId: string | null;
  if (requirementId) {
    const requirement = await tx.requirement.findUnique({ where: { id: requirementId } });
    topicId = requirement?.topicId ?? null;
    data.topicId = null;
  } else if (input.topicId !== undefined) {
    topicId = (await resolveOptionalTopic(tx, input.topicId))?.id ?? null;
    data.topicId = topicId;
  } else {
    topicId = effectiveBefore;
    data.topicId = topicId;
  }
  changes.add('topic', await namedTopic(tx, effectiveBefore), await namedTopic(tx, topicId));
}

/** 取消任务（取消需求时一起取消）。 */
export async function cancelTask(tx: Tx, actor: Actor, task: Task, reason: string) {
  const now = new Date();
  await tx.task.update({
    where: { id: task.id },
    data: { status: 'cancelled', ...modifiedBy(actor, now) },
  });
  await recordEvent(tx, actor, { type: 'task', id: task.id }, {
    kind: 'changed',
    changes: [{ field: 'status', from: task.status, to: 'cancelled' }],
    reason,
  }, { skipNotification: true });
}

/**
 * 自动推进需求状态（spec 02 "需求和任务的状态关系"）：
 * 1. 需求待排期 / 待开始，有任务进入进行中 → 进行中；
 * 2. 需求进行中，所有未取消的任务都已完成 → 验收中；
 * 3. 需求验收中，有任务退回进行中 → 进行中。
 */
async function advanceRequirement(tx: Tx, actor: Actor, task: Task, previous: string) {
  if (!task.requirementId) return;
  const requirement = await tx.requirement.findUnique({ where: { id: task.requirementId } });
  if (!requirement) return;
  const from = requirement.status as RequirementStatus;
  let to: RequirementStatus | null = null;

  if ((from === 'backlog' || from === 'planned') && task.status === 'in_progress') {
    to = 'in_progress';
  } else if (from === 'reviewing' && task.status === 'in_progress' && previous !== 'todo') {
    to = 'in_progress';
  } else if (from === 'in_progress' && task.status === 'done') {
    const siblings = await tx.task.findMany({
      where: { requirementId: requirement.id, status: { not: 'cancelled' } },
      select: { status: true },
    });
    if (siblings.length > 0 && siblings.every((t) => t.status === 'done')) to = 'reviewing';
  }
  if (!to) return;

  const now = new Date();
  await tx.requirement.update({
    where: { id: requirement.id },
    data: { ...statusSideEffects(requirement, to, now), updatedAt: now, lastActivityAt: now },
  });
  await recordEvent(
    tx,
    actor,
    { type: 'requirement', id: requirement.id },
    {
      kind: 'changed',
      changes: [{ field: 'status', from, to }],
      triggeredBy: { type: 'task', id: task.id, title: task.title, status: task.status },
    },
    { automatic: true },
  );
}
