// 跨对象的查询：我的待办、团队概览、动态、变更记录、搜索。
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
  type Via,
} from '../contracts/enums.ts';
import type {
  ActivityInput,
  AggregateInput,
  HistoryInput,
  ListUsersInput,
  SearchInput,
} from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Ctx } from './context.ts';
import { parseEvent } from './journal.ts';
import { getNodeRef, resolveTopic } from './refs.ts';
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
export async function overview(ctx: Ctx, input: { topicId?: string; groupBy?: 'member' } = {}): Promise<TopicOverview> {
  const db = ctx.db;
  const scope = input.topicId ? await topicScope(db, (await resolveTopic(db, input.topicId)).id) : null;
  const requirementWhere: Prisma.RequirementWhereInput = {
    ...(scope ? { id: { in: scope.requirementIds } } : {}),
  };
  const taskWhere: Prisma.TaskWhereInput = {
    status: { notIn: [...TASK_CLOSED] },
    ...(scope ? { id: { in: scope.taskIds } } : {}),
  };
  const [requirementRows, taskRows] = await Promise.all([
    db.requirement.findMany({ where: requirementWhere, orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }] }),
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
  if (input.groupBy === 'member') for (const r of requirements) {
    for (const owner of r.owners) {
      if (['in_progress', 'reviewing', 'ready', 'rolling_out'].includes(r.status)) personOf(owner).requirements.push(r);
      if (r.blocked) personOf(owner).blockedCount += 1;
    }
  }
  if (input.groupBy === 'member') for (const t of tasks) {
    for (const assignee of t.assignees) {
      if (['in_progress', 'to_review', 'reviewing'].includes(t.status)) personOf(assignee).tasks.push(t);
      if (t.blocked) personOf(assignee).blockedCount += 1;
    }
  }

  const horizon = addDays(14);
  const upcoming = requirements
    .filter((r) => !REQUIREMENT_CLOSED.includes(r.status) && r.dueDate && r.dueDate >= addDays(0) && r.dueDate <= horizon)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  const blocked = [...requirements, ...tasks]
    .filter((item) => item.blocked && !['done', 'cancelled'].includes(item.status))
    .sort((a, b) => (a.blockedAt ?? '').localeCompare(b.blockedAt ?? ''));

  const scopeFilter: NodeFilter = scope ? { OR: scope.filter } : {};
  const since = new Date(Date.now() - 7 * DAY);
  const progressRows = await db.comment.findMany({
    where: { ...scopeFilter, kind: 'system', createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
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

  const rowById = new Map(requirementRows.map((r) => [r.id, r]));
  const buildProgress = (items: typeof requirements) => {
    const eligible = items.filter((r) => r.status !== 'cancelled');
    const done = eligible.filter((r) => r.status === 'done').length;
    return {
      requirements: items,
      total: eligible.length, done,
      completedRecently: items.filter((r) => r.status === 'done' && (rowById.get(r.id)?.actualDoneAt?.getTime() ?? 0) >= since.getTime()),
      startedRecently: items.filter((r) => (rowById.get(r.id)?.actualStartAt?.getTime() ?? 0) >= since.getTime()),
      overdue: items.filter((r) => !REQUIREMENT_CLOSED.includes(r.status) && r.dueDate && r.dueDate < addDays(0)),
    };
  };
  const byTopic = new Map<string, typeof requirements>();
  for (const r of requirements) {
    const key = r.topic?.id ?? '';
    byTopic.set(key, [...(byTopic.get(key) ?? []), r]);
  }
  const topicRows = input.topicId ? [] : await db.topic.findMany({ where: { archived: false }, orderBy: { name: 'asc' } });
  for (const topic of topicRows) if (!byTopic.has(topic.id)) byTopic.set(topic.id, []);
  if (tasks.some((t) => !t.topic) && !byTopic.has('')) byTopic.set('', []);
  const topicRefs = new Map(topicRows.map((t) => [t.id, { id: t.id, name: t.name }]));
  return {
    ...buildProgress(requirements),
    topics: [...byTopic.entries()].map(([id, items]) => ({ topic: items[0]?.topic ?? topicRefs.get(id) ?? null, ...buildProgress(items) })),
    ...(input.groupBy === 'member' ? { people: [...people.values()].sort((a, b) => a.user.name.localeCompare(b.user.name)) } : {}),
    blocked,
    upcoming,
    recentProgress: await toComments(db, progress),
  };
}

export async function myItems(ctx: Ctx): Promise<MyItems> {
  const db = ctx.db;
  const me = ctx.actor.userId;
  const memberships = await db.member.findMany({ where: { userId: me } });
  const ids = (type: string, duty?: string) => memberships.filter((m) => m.nodeType === type && (!duty || m.duty === duty)).map((m) => m.nodeId);
  const [toReview, doing, owned, blockedTasks, ideas] = await Promise.all([
    db.task.findMany({ where: { id: { in: ids('task', 'reviewer') }, status: { in: ['to_review', 'reviewing'] } }, orderBy: { lastActivityAt: 'desc' } }),
    db.task.findMany({ where: { id: { in: ids('task') }, status: { notIn: [...TASK_CLOSED] } }, orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }] }),
    db.requirement.findMany({ where: { id: { in: ids('requirement') }, status: { notIn: [...REQUIREMENT_CLOSED] } }, orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }] }),
    db.task.findMany({ where: { id: { in: ids('task') }, blocked: true, status: { notIn: [...TASK_CLOSED] } } }),
    db.idea.findMany({ where: { proposerId: me, status: { notIn: [...IDEA_CLOSED] } }, orderBy: { lastActivityAt: 'desc' } }),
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

/** 批量读取跨 Topic 视图。筛选在组装后应用，成员和任务计数均为批量查询。 */
export async function aggregate(ctx: Ctx, input: AggregateInput = {}) {
  const [rr, tr] = await Promise.all([
    ctx.db.requirement.findMany({ orderBy: { lastActivityAt: 'desc' } }),
    input.includeTasks ? ctx.db.task.findMany({ orderBy: { lastActivityAt: 'desc' } }) : Promise.resolve([]),
  ]);
  const [rs, ts] = await Promise.all([toRequirementSummaries(ctx.db, rr), toTaskSummaries(ctx.db, tr)]);
  const requirements = rs.map((r, i) => ({ ...r, actualStartAt: rr[i]!.actualStartAt?.toISOString() ?? null, actualDoneAt: rr[i]!.actualDoneAt?.toISOString() ?? null }));
  const tasks = ts.map((t, i) => ({ ...t, actualStartAt: tr[i]!.actualStartAt?.toISOString() ?? null, actualDoneAt: tr[i]!.actualDoneAt?.toISOString() ?? null }));
  const today = new Date().toISOString().slice(0, 10);
  const matches = (item: (typeof requirements)[number] | (typeof tasks)[number]) => {
    const closed = ['done', 'cancelled'].includes(item.status);
    const start = ('plannedStartDate' in item && item.plannedStartDate) || item.actualStartAt || item.createdAt;
    const end = (item.status === 'done' && item.actualDoneAt) || (!closed && item.dueDate && item.dueDate < today ? today : item.dueDate) || today;
    return (!input.topicIds?.length || input.topicIds.includes(item.topic?.id ?? 'none')) &&
      (!input.memberId || item.members.some((m) => m.user.id === input.memberId)) &&
      (!input.mine || item.members.some((m) => m.user.id === ctx.actor.userId)) &&
      (!input.role || item.members.some((m) => m.role === input.role)) &&
      (!input.status?.length || input.status.includes(item.status)) &&
      (!input.priority?.length || input.priority.includes(item.priority)) &&
      (!input.type?.length || input.type.includes(item.type)) &&
      (!input.overdue || (!!item.dueDate && item.dueDate < today && !closed)) &&
      (!input.blocked || item.blocked) && (!input.unfinished || !closed) &&
      (!input.query || item.title.toLocaleLowerCase().includes(input.query.toLocaleLowerCase())) &&
      (!input.from || end.slice(0, 10) >= input.from) && (!input.to || start.slice(0, 10) <= input.to);
  };
  return { requirements: requirements.filter(matches), tasks: tasks.filter(matches) };
}

export async function boardSummary(ctx: Ctx, input: AggregateInput = {}) {
  const data = await aggregate(ctx, { ...input, includeTasks: true });
  const today = new Date().toISOString().slice(0, 10);
  const items = [...data.requirements.map((x) => ({ ...x, nodeType: 'requirement' as const })), ...data.tasks.map((x) => ({ ...x, nodeType: 'task' as const }))];
  const byStatus: Record<string, number> = {}, byTopic: Record<string, number> = {}, byPerson: Record<string, number> = {};
  for (const item of items) {
    byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;
    const topic = item.topic?.name ?? '未归类'; byTopic[topic] = (byTopic[topic] ?? 0) + 1;
    for (const id of new Set(item.members.map((m) => m.user.id))) byPerson[id] = (byPerson[id] ?? 0) + 1;
  }
  return { byStatus, byTopic, ...(input.includePersonSummary ? { byPerson } : {}), overdue: items.filter((x) => x.dueDate && x.dueDate < today && !['done', 'cancelled'].includes(x.status)), blocked: items.filter((x) => x.blocked && !['done', 'cancelled'].includes(x.status)) };
}
