// 跨对象的查询：我的待办、团队概览、动态、决策记录、变更记录、搜索。
import type { Prisma } from '@prisma/client';
import type {
  Comment,
  HistoryEntry,
  MyItems,
  PersonWork,
  SearchResult,
  TopicOverview,
  UserRef,
} from '../contracts/dto.ts';
import {
  IDEA_CLOSED,
  REQUIREMENT_CLOSED,
  TASK_CLOSED,
  type NodeType,
  type Via,
} from '../contracts/enums.ts';
import type {
  ActivityInput,
  HistoryInput,
  ListDecisionsInput,
  ListUsersInput,
  SearchInput,
} from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Ctx } from './context.ts';
import { parseEvent } from './journal.ts';
import { getNodeRef, resolveTagsForFilter, resolveTopic, resolveUser } from './refs.ts';
import { tagFilterIds } from './tags.ts';
import {
  iso,
  loadUsers,
  toComments,
  toIdeaSummaries,
  toRequirementSummaries,
  toTaskSummaries,
  toTopics,
} from './views.ts';

type NodeFilter = Prisma.CommentWhereInput;

/** 一个 Topic 覆盖的全部节点：Topic 本身、其下需求、直接挂的任务和需求里的任务。 */
async function topicScope(tx: Tx, topicId: string) {
  const requirements = await tx.requirement.findMany({ where: { topicId }, select: { id: true } });
  const requirementIds = requirements.map((r) => r.id);
  const tasks = await tx.task.findMany({
    where: { OR: [{ topicId, requirementId: null }, { requirementId: { in: requirementIds } }] },
    select: { id: true },
  });
  const taskIds = tasks.map((t) => t.id);
  const filter: NodeFilter[] = [
    { nodeType: 'topic', nodeId: topicId },
    { nodeType: 'requirement', nodeId: { in: requirementIds } },
    { nodeType: 'task', nodeId: { in: taskIds } },
  ];
  return { requirementIds, taskIds, filter };
}

const DAY = 24 * 3600 * 1000;

function addDays(days: number): string {
  return new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
}

/** 团队概览：不传 topicId 时覆盖全团队。 */
export async function overview(ctx: Ctx, input: { topicId?: string } = {}): Promise<TopicOverview> {
  const db = ctx.db;
  const scope = input.topicId ? await topicScope(db, (await resolveTopic(db, input.topicId)).id) : null;
  const requirementWhere: Prisma.RequirementWhereInput = {
    status: { notIn: [...REQUIREMENT_CLOSED] },
    ...(scope ? { id: { in: scope.requirementIds } } : {}),
  };
  const taskWhere: Prisma.TaskWhereInput = {
    status: { notIn: [...TASK_CLOSED] },
    ...(scope ? { id: { in: scope.taskIds } } : {}),
  };
  const [requirementRows, taskRows] = await Promise.all([
    db.requirement.findMany({ where: requirementWhere, orderBy: { priority: 'asc' } }),
    db.task.findMany({ where: taskWhere, orderBy: { priority: 'asc' } }),
  ]);
  const [requirements, tasks] = await Promise.all([
    toRequirementSummaries(db, requirementRows),
    toTaskSummaries(db, taskRows),
  ]);

  const people = new Map<string, PersonWork>();
  const personOf = (user: UserRef) => {
    const existing = people.get(user.id);
    if (existing) return existing;
    const created: PersonWork = { user, requirements: [], tasks: [], blockedCount: 0 };
    people.set(user.id, created);
    return created;
  };
  for (const r of requirements) {
    if (!r.owner) continue;
    if (['in_progress', 'reviewing', 'ready', 'rolling_out'].includes(r.status)) {
      personOf(r.owner).requirements.push(r);
    }
    if (r.blocked) personOf(r.owner).blockedCount += 1;
  }
  for (const t of tasks) {
    if (!t.assignee) continue;
    if (['in_progress', 'to_review', 'reviewing'].includes(t.status)) {
      personOf(t.assignee).tasks.push(t);
    }
    if (t.blocked) personOf(t.assignee).blockedCount += 1;
  }

  const horizon = addDays(14);
  const upcoming = requirements
    .filter((r) => r.dueDate && r.dueDate <= horizon)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  const blocked = [...requirements, ...tasks]
    .filter((item) => item.blocked)
    .sort((a, b) => (a.blockedAt ?? '').localeCompare(b.blockedAt ?? ''));

  const scopeFilter: NodeFilter = scope ? { OR: scope.filter } : {};
  const since = new Date(Date.now() - 7 * DAY);
  const [progressRows, decisionRows] = await Promise.all([
    db.comment.findMany({
      where: { ...scopeFilter, kind: 'system', createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    db.comment.findMany({
      where: { ...scopeFilter, isDecision: true, retracted: false },
      orderBy: { decidedAt: 'desc' },
      take: 10,
    }),
  ]);
  const milestones = ['reviewing', 'ready', 'rolling_out', 'done'];
  const progress = progressRows
    .filter((c) => {
      const event = parseEvent(c.event);
      if (c.nodeType !== 'requirement' || !event) return false;
      if (event.kind === 'created') return true;
      return (
        event.kind === 'changed' &&
        event.changes.some((ch) => ch.field === 'status' && milestones.includes(String(ch.to)))
      );
    })
    .slice(0, 20);

  return {
    people: [...people.values()].sort(
      (a, b) => b.tasks.length + b.requirements.length - (a.tasks.length + a.requirements.length),
    ),
    blocked,
    upcoming,
    recentProgress: await toComments(db, progress),
    recentDecisions: await toComments(db, decisionRows),
  };
}

export async function myItems(ctx: Ctx): Promise<MyItems> {
  const db = ctx.db;
  const me = ctx.actor.userId;
  const openTask = { status: { notIn: [...TASK_CLOSED] } };
  const [toReview, doing, owned, blockedTasks, ideas] = await Promise.all([
    db.task.findMany({
      where: { reviewerId: me, status: { in: ['to_review', 'reviewing'] } },
      orderBy: { lastActivityAt: 'desc' },
    }),
    db.task.findMany({
      where: { assigneeId: me, status: { in: ['todo', 'in_progress', 'to_review', 'reviewing'] } },
      orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }],
    }),
    db.requirement.findMany({
      where: { ownerId: me, status: { notIn: [...REQUIREMENT_CLOSED] } },
      orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }],
    }),
    db.task.findMany({ where: { assigneeId: me, blocked: true, ...openTask } }),
    db.idea.findMany({
      where: { proposerId: me, status: { notIn: [...IDEA_CLOSED] } },
      orderBy: { lastActivityAt: 'desc' },
    }),
  ]);

  return {
    toReview: await toTaskSummaries(db, toReview),
    doingTasks: await toTaskSummaries(db, doing),
    ownedRequirements: await toRequirementSummaries(db, owned),
    blocked: {
      requirements: await toRequirementSummaries(
        db,
        owned.filter((r) => r.blocked),
      ),
      tasks: await toTaskSummaries(db, blockedTasks),
    },
    mentions: await mentionsOf(ctx, me),
    ideas: await toIdeaSummaries(db, ideas),
  };
}

/** 最近 @ 我的评论，以及回复我参与过的讨论串的评论。 */
async function mentionsOf(ctx: Ctx, me: string): Promise<Comment[]> {
  const db = ctx.db;
  const since = new Date(Date.now() - 30 * DAY);
  const [mentions, mine] = await Promise.all([
    db.commentMention.findMany({ where: { userId: me }, select: { commentId: true } }),
    db.comment.findMany({
      where: { authorId: me, createdAt: { gte: new Date(Date.now() - 90 * DAY) } },
      select: { id: true, parentId: true },
    }),
  ]);
  const threads = [...new Set(mine.map((c) => c.parentId ?? c.id))];
  const rows = await db.comment.findMany({
    where: {
      kind: 'user',
      retracted: false,
      authorId: { not: me },
      createdAt: { gte: since },
      OR: [{ id: { in: mentions.map((m) => m.commentId) } }, { parentId: { in: threads } }],
    },
    orderBy: { createdAt: 'desc' },
    take: 30,
  });
  return toComments(db, rows);
}

/** 最近动态：评论和系统事件，按时间倒序。 */
export async function activity(ctx: Ctx, input: ActivityInput = {}): Promise<Comment[]> {
  const db = ctx.db;
  const where: Prisma.CommentWhereInput = { parentId: null };
  if (input.topicId) {
    const scope = await topicScope(db, (await resolveTopic(db, input.topicId)).id);
    where.OR = scope.filter;
  }
  const rows = await db.comment.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: input.limit ?? 50,
  });
  return toComments(db, rows);
}

export async function listDecisions(ctx: Ctx, input: ListDecisionsInput = {}): Promise<Comment[]> {
  const db = ctx.db;
  const where: Prisma.CommentWhereInput = { isDecision: true, retracted: false };
  const and: Prisma.CommentWhereInput[] = [];
  if (!input.includeSuperseded) where.supersededBy = null;
  if (input.node) and.push({ nodeType: input.node.type, nodeId: input.node.id });
  if (input.topicId) {
    const scope = await topicScope(db, (await resolveTopic(db, input.topicId)).id);
    and.push({ OR: scope.filter });
  }
  if (input.tags?.length) {
    const tagIds = await resolveTagsForFilter(db, input.tags);
    if (!tagIds) return [];
    const types: NodeType[] = ['idea', 'requirement', 'task'];
    const ids = await Promise.all(types.map((t) => tagFilterIds(db, t, tagIds)));
    and.push({ OR: types.map((t, i) => ({ nodeType: t, nodeId: { in: ids[i] ?? [] } })) });
  }
  if (input.deciderId) {
    const user = await resolveUser(db, input.deciderId);
    const rows = await db.commentDecider.findMany({ where: { userId: user.id } });
    and.push({ id: { in: rows.map((r) => r.commentId) } });
  }
  if (input.after || input.before) {
    where.decidedAt = {
      ...(input.after ? { gte: new Date(input.after) } : {}),
      ...(input.before ? { lte: new Date(input.before) } : {}),
    };
  }
  if (input.query) and.push({ body: { contains: input.query } });
  const rows = await db.comment.findMany({
    where: { ...where, AND: and },
    orderBy: { decidedAt: 'desc' },
    take: input.limit ?? 100,
  });
  return toComments(db, rows);
}

/** 节点的结构化变更记录，可按字段过滤。 */
export async function history(ctx: Ctx, input: HistoryInput): Promise<HistoryEntry[]> {
  await getNodeRef(ctx.db, input.node);
  const rows = await ctx.db.comment.findMany({
    where: { nodeType: input.node.type, nodeId: input.node.id, kind: 'system' },
    orderBy: { createdAt: 'asc' },
  });
  const user = await loadUsers(ctx.db, rows.map((r) => r.actorId));
  const entries: HistoryEntry[] = [];
  for (const row of rows) {
    const event = parseEvent(row.event);
    if (!event) continue;
    if (input.field) {
      if (event.kind !== 'changed') continue;
      const changes = event.changes.filter((c) => c.field === input.field);
      if (changes.length === 0) continue;
      entries.push({
        at: iso(row.createdAt),
        actor: user(row.actorId),
        via: row.via as Via,
        event: { ...event, changes },
        commentId: row.id,
      });
    } else {
      entries.push({
        at: iso(row.createdAt),
        actor: user(row.actorId),
        via: row.via as Via,
        event,
        commentId: row.id,
      });
    }
  }
  return entries;
}

export async function search(ctx: Ctx, input: SearchInput): Promise<SearchResult> {
  const db = ctx.db;
  const q = input.query;
  const take = input.limit ?? 20;
  const text = (field: string) => ({ [field]: { contains: q } });
  const [topics, ideas, requirements, tasks] = await Promise.all([
    db.topic.findMany({ where: { OR: [text('name'), text('description')] }, take }),
    db.idea.findMany({
      where: { OR: [text('title'), text('description'), text('conclusion')] },
      orderBy: { lastActivityAt: 'desc' },
      take,
    }),
    db.requirement.findMany({
      where: { OR: [text('title'), text('description')] },
      orderBy: { lastActivityAt: 'desc' },
      take,
    }),
    db.task.findMany({
      where: { OR: [text('title'), text('description')] },
      orderBy: { lastActivityAt: 'desc' },
      take,
    }),
  ]);
  return {
    topics: await toTopics(db, topics),
    ideas: await toIdeaSummaries(db, ideas),
    requirements: await toRequirementSummaries(db, requirements),
    tasks: await toTaskSummaries(db, tasks),
  };
}

export async function listUsers(ctx: Ctx, input: ListUsersInput = {}): Promise<UserRef[]> {
  return ctx.db.user.findMany({
    where: input.query ? { name: { contains: input.query } } : {},
    select: { id: true, name: true, avatarUrl: true },
    orderBy: { name: 'asc' },
  });
}
