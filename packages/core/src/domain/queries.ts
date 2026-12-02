// 跨对象的查询：我的待办、团队概览、动态、变更记录、搜索。
import type { Prisma } from '@prisma/client';
import { ganttInterval } from '../contracts/gantt.ts';
import { invalid } from './errors.ts';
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
import { isRestrictedClient, type Ctx } from './context.ts';
import { parseEvent } from './journal.ts';
import { activityPageIds, activityRowSelect, businessActivities, compareActivity } from './business-activity.ts';
import { getNodeRef, resolveTopic, resolveUser } from './refs.ts';
import {
  iso,
  requirementSummaryPage,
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

function calendarFormatter(timezone: string) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
  try { return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: timezone }); }
  catch { return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'Asia/Shanghai' }); }
}
async function timezoneFor(ctx: Ctx): Promise<string> {
  const user = await ctx.db.user.findUnique({ where: { id: ctx.actor.userId }, select: { timezone: true } });
  return user?.timezone || 'Asia/Shanghai';
}
async function todayFor(ctx: Ctx): Promise<string> { return calendarFormatter(await timezoneFor(ctx)).format(new Date()); }
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** 团队概览：不传 topicId 时覆盖全团队。 */
export async function overview(ctx: Ctx, input: { topicId?: string; groupBy?: 'member' } = {}): Promise<TopicOverview> {
  const db = ctx.db;
  const scope = input.topicId ? await topicScope(db, (await resolveTopic(db, input.topicId)).id) : null;
  const closedRequirements = await db.requirement.findMany({ where: { status: { in: [...REQUIREMENT_CLOSED] } }, select: { id: true } });
  const since = new Date(Date.now() - 7 * DAY);
  const scopeWhere: Prisma.RequirementWhereInput = scope ? { id: { in: scope.requirementIds } } : {};
  const taskWhere: Prisma.TaskWhereInput = {
    status: { notIn: [...TASK_CLOSED] },
    OR: [{ requirementId: null }, { requirementId: { notIn: closedRequirements.map((r) => r.id) } }],
    ...(scope ? { id: { in: scope.taskIds } } : {}),
  };
  const [requirementRows, taskRows, counts] = await Promise.all([
    db.requirement.findMany({ where: scopeWhere, orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }] }),
    db.task.findMany({ where: taskWhere, orderBy: { priority: 'asc' } }),
    db.requirement.groupBy({ by: ['topicId', 'status'], where: scopeWhere, _count: { _all: true } }),
  ]);
  const [allRequirements, tasks] = await Promise.all([
    toRequirementSummaries(db, requirementRows),
    toTaskSummaries(db, taskRows),
  ]);

  // Unknown historical close dates remain visible instead of guessing from activity.
  const requirements = allRequirements.filter((r) => !REQUIREMENT_CLOSED.includes(r.status) || !r.closedAt || new Date(r.closedAt) >= since);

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

  const today = await todayFor(ctx);
  const horizon = addDays(today, 14);
  const upcoming = requirements
    .filter((r) => !REQUIREMENT_CLOSED.includes(r.status) && r.dueDate && r.dueDate >= today && r.dueDate <= horizon)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  const blocked = [...requirements, ...tasks]
    .filter((item) => item.blocked && !['done', 'cancelled'].includes(item.status))
    .sort((a, b) => (a.blockedAt ?? '').localeCompare(b.blockedAt ?? ''));

  const scopeFilter: NodeFilter = scope ? { OR: scope.filter } : {};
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
  const buildProgress = (items: typeof requirements, topicId?: string | null) => {
    const selected = topicId === undefined ? counts : counts.filter((c) => c.topicId === topicId);
    const statusCounts: Record<string, number> = {};
    for (const c of selected) statusCounts[c.status] = (statusCounts[c.status] ?? 0) + c._count._all;
    const total = selected.filter((c) => c.status !== 'cancelled').reduce((n, c) => n + c._count._all, 0);
    const done = statusCounts.done ?? 0;
    return {
      requirements: items,
      total, done, statusCounts,
      completedRecently: items.filter((r) => r.status === 'done' && (r.closedAt ? new Date(r.closedAt).getTime() : 0) >= since.getTime()),
      startedRecently: items.filter((r) => (rowById.get(r.id)?.actualStartAt?.getTime() ?? 0) >= since.getTime()),
      overdue: items.filter((r) => !REQUIREMENT_CLOSED.includes(r.status) && r.dueDate && r.dueDate < today),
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
    ...buildProgress(requirements.sort(compareActivity)),
    followUpTasks: tasks,
    topics: [...byTopic.entries()].map(([id, items]) => { const { total, done, statusCounts } = buildProgress(items, id || null); return { topic: items[0]?.topic ?? topicRefs.get(id) ?? null, total, done, statusCounts }; }),
    ...(input.groupBy === 'member' ? { people: [...people.values()].sort((a, b) => a.user.name.localeCompare(b.user.name)) } : {}),
    blocked,
    upcoming,
    recentProgress: await toComments(db, progress),
  };
}

export async function myItems(ctx: Ctx): Promise<MyItems> {
  const db = ctx.db;
  const me = ctx.actor.userId;
  const closedRequirements = await db.requirement.findMany({ where: { status: { in: [...REQUIREMENT_CLOSED] } }, select: { id: true } });
  const activeParent: Prisma.TaskWhereInput = { OR: [{ requirementId: null }, { requirementId: { notIn: closedRequirements.map((r) => r.id) } }] };
  const memberships = await db.member.findMany({ where: { userId: me } });
  const ids = (type: string, duty?: string) => memberships.filter((m) => m.nodeType === type && (!duty || m.duty === duty)).map((m) => m.nodeId);
  const [toReview, doing, owned, blockedTasks, ideas] = await Promise.all([
    db.task.findMany({ where: { ...activeParent, id: { in: ids('task', 'reviewer') }, status: { in: ['to_review', 'reviewing'] } }, orderBy: { lastActivityAt: 'desc' } }),
    db.task.findMany({ where: { ...activeParent, id: { in: ids('task') }, status: { notIn: [...TASK_CLOSED] } }, orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }] }),
    db.requirement.findMany({ where: { id: { in: ids('requirement') }, status: { notIn: [...REQUIREMENT_CLOSED] } }, orderBy: [{ priority: 'asc' }, { lastActivityAt: 'desc' }] }),
    db.task.findMany({ where: { ...activeParent, id: { in: ids('task') }, blocked: true, status: { notIn: [...TASK_CLOSED] } } }),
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

/** Fetch one extra row so the last full page is distinguishable from a continuing page. */
export async function pageItems<I extends { offset?: number; limit?: number }, T>(
  load: (input: I) => Promise<T[]>,
  input: I,
  defaultLimit = 200,
) {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? defaultLimit;
  const rows = await load({ ...input, offset, limit: limit + 1 });
  const hasMore = rows.length > limit;
  return { items: rows.slice(0, limit), offset, limit, hasMore, nextOffset: hasMore ? offset + limit : null };
}

function validateRange(from?: string, to?: string) {
  if (from && to && from > to) throw invalid('开始日期不能晚于结束日期');
}

/** First instant of the requested local date, including zones that change offset at midnight. */
function localDayBoundary(day: string, formatter: Intl.DateTimeFormat, exclusiveEnd: boolean) {
  const midnightUTC = Date.parse(day + 'T00:00:00Z');
  let lo = midnightUTC - DAY;
  let hi = midnightUTC + 2 * DAY;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const localDate = formatter.format(new Date(mid));
    if (localDate < day || (exclusiveEnd && localDate === day)) lo = mid + 1;
    else hi = mid;
  }
  return new Date(lo);
}

/** 最近动态：评论和系统事件，按时间倒序。 */
export async function activity(ctx: Ctx, input: ActivityInput = {}): Promise<Comment[]> {
  const db = ctx.db;
  validateRange(input.from, input.to);
  const where: Prisma.CommentWhereInput = input.includeReplies ? {} : { parentId: null };
  if (input.from || input.to) {
    const formatter = calendarFormatter(await timezoneFor(ctx));
    where.createdAt = {
      ...(input.from && { gte: localDayBoundary(input.from, formatter, false) }),
      ...(input.to && { lt: localDayBoundary(input.to, formatter, true) }),
    };
  }
  if (input.topicId) {
    const scope = await topicScope(db, (await resolveTopic(db, input.topicId)).id);
    where.OR = scope.filter;
  }
  const rows = await db.comment.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    skip: input.offset ?? 0,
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
    if (isRestrictedClient(row.clientName)) continue;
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
  const skip = input.offset ?? 0;
  const text = (field: string) => ({ [field]: { contains: q } });
  const [topics, ideas, requirements, tasks] = await Promise.all([
    db.topic.findMany({ where: { OR: [text('name'), text('description')] }, orderBy: { id: 'asc' }, take, skip }),
    db.idea.findMany({
      where: { OR: [text('title'), text('description'), text('conclusion')] },
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
      take, skip,
    }),
    db.requirement.findMany({ where: { OR: [text('title'), text('description')] }, select: activityRowSelect }),
    db.task.findMany({ where: { OR: [text('title'), text('description')] }, select: activityRowSelect }),
  ]);
  const activity = await businessActivities(db, skip < requirements.length ? requirements : [], skip < tasks.length ? tasks : []);
  const taskIds = activityPageIds(activity.tasks, skip, take);
  const [topicResults, ideaResults, reqResults, taskRows] = await Promise.all([
    toTopics(db, topics),
    toIdeaSummaries(db, ideas),
    requirementSummaryPage(db, activity.requirements, skip, take),
    taskIds.length ? db.task.findMany({ where: { id: { in: taskIds } } }) : [],
  ]);
  const taskResults = await toTaskSummaries(db, taskRows, activity.tasks);
  return { topics: topicResults, ideas: ideaResults, requirements: reqResults, tasks: taskResults.sort(compareActivity) };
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
  validateRange(input.from, input.to);
  const ganttWindow = input.dateMode === 'gantt' && (input.from || input.to)
    ? { start: input.from ?? '0000-01-01', end: input.to ?? '9999-12-31' }
    : undefined;
  if (input.memberId !== undefined && input.memberIds !== undefined) throw invalid('memberId 与 memberIds 不能同时使用');
  if (input.role !== undefined && input.roles !== undefined) throw invalid('role 与 roles 不能同时使用');
  const memberRefs = input.memberIds ?? (input.memberId ? [input.memberId] : []);
  const roles = input.roles ?? (input.role ? [input.role] : []);
  const [timezone, members, topics] = await Promise.all([
    timezoneFor(ctx),
    Promise.all([...new Set(memberRefs)].map(ref => resolveUser(ctx.db, ref))),
    Promise.all((input.topicIds ?? []).map(async ref => ref === 'none' ? ref : (await resolveTopic(ctx.db, ref)).id)),
  ]);
  const memberIds = new Set(members.map(m => m.id));
  const showClosed = input.includeClosed ?? (input.dateMode !== 'gantt' ||
    input.status?.some(status => status === 'done' || status === 'cancelled'));
  const formatter = calendarFormatter(timezone);
  const effectiveTimezone = formatter.resolvedOptions().timeZone;
  if (!memberIds.size && input.mine) memberIds.add(ctx.actor.userId);
  const today = formatter.format(new Date());
  const [rr, tr] = await Promise.all([
    ctx.db.requirement.findMany({ orderBy: { lastActivityAt: 'desc' } }),
    input.includeTasks ? ctx.db.task.findMany({ orderBy: { lastActivityAt: 'desc' } }) : Promise.resolve([]),
  ]);
  const activity = await businessActivities(ctx.db, rr, tr, input.includeActivityDates || ganttWindow ? formatter : undefined);
  const [rs, ts] = await Promise.all([
    toRequirementSummaries(ctx.db, rr, activity.requirements),
    toTaskSummaries(ctx.db, tr, activity.tasks),
  ]);
  const requirements = rs.map((r, i) => ({ ...r, actualStartAt: rr[i]!.actualStartAt?.toISOString() ?? null, actualDoneAt: rr[i]!.actualDoneAt?.toISOString() ?? null }));
  const tasks = ts.map((t, i) => ({ ...t, actualStartAt: tr[i]!.actualStartAt?.toISOString() ?? null, actualDoneAt: tr[i]!.actualDoneAt?.toISOString() ?? null }));
  const matches = (item: (typeof requirements)[number] | (typeof tasks)[number]) => {
    const closed = ['done', 'cancelled'].includes(item.status);
    const start = ('plannedStartDate' in item && item.plannedStartDate) || item.actualStartAt || item.createdAt;
    const end = (closed && item.closedAt) || (!closed && item.dueDate && item.dueDate < today ? today : item.dueDate) || today;
    const matchesWindow = ganttWindow
      ? !!ganttInterval(item, effectiveTimezone, ganttWindow)
      : (!input.from || (end.length > 10 ? formatter.format(new Date(end)) : end) >= input.from)
        && (!input.to || (start.length > 10 ? formatter.format(new Date(start)) : start) <= input.to);
    return matchesWindow && (showClosed || !closed) &&
      (!input.topicIds?.length || topics.includes(item.topic?.id ?? 'none')) &&
      (!(memberIds.size || roles.length) || item.members.some((m) =>
        (!memberIds.size || memberIds.has(m.user.id)) && (!roles.length || (!!m.role && roles.includes(m.role))))) &&
      (!input.mine || !members.length || item.members.some((m) => m.user.id === ctx.actor.userId)) &&
      (!input.status?.length || input.status.includes(item.status)) &&
      (!input.priority?.length || input.priority.includes(item.priority)) &&
      (!input.type?.length || input.type.includes(item.type)) &&
      (!input.overdue || (!!item.dueDate && item.dueDate < today && !closed)) &&
      (!input.blocked || item.blocked) && (!input.unfinished || !closed) &&
      (!input.query || item.title.toLocaleLowerCase().includes(input.query.toLocaleLowerCase()));
  };
  const matchedRequirements = requirements.filter(matches).sort(compareActivity);
  const matchedTasks = tasks.filter(matches).sort(compareActivity);
  if (input.dateMode === 'gantt' && input.includeTasks) {
    const parentIds = new Set(matchedTasks.flatMap(task => task.requirement ? [task.requirement.id] : []));
    for (const match of matchedRequirements) parentIds.delete(match.id);
    return {
      requirements: matchedRequirements, tasks: matchedTasks,
      parentRequirements: requirements.filter(r => parentIds.has(r.id)).sort(compareActivity),
    };
  }
  return { requirements: matchedRequirements, tasks: matchedTasks };
}

export async function boardSummary(ctx: Ctx, input: AggregateInput = {}) {
  const data = await aggregate(ctx, { ...input, includeTasks: input.includeTasks ?? true });
  const today = await todayFor(ctx);
  const items = [...data.requirements.map((x) => ({ ...x, nodeType: 'requirement' as const })), ...data.tasks.map((x) => ({ ...x, nodeType: 'task' as const }))];
  const counts = () => ({ total: 0, byStatus: Object.create(null) as Record<string, number>, byTopic: Object.create(null) as Record<string, number> });
  const combined = counts();
  const byNodeType = { requirement: counts(), task: counts() };
  const byPerson: Record<string, number> = Object.create(null);
  for (const item of items) {
    const topic = item.topic?.name ?? '未归类';
    for (const group of [combined, byNodeType[item.nodeType]]) {
      group.total++;
      group.byStatus[item.status] = (group.byStatus[item.status] ?? 0) + 1;
      group.byTopic[topic] = (group.byTopic[topic] ?? 0) + 1;
    }
    if (input.includePersonSummary) {
      for (const id of new Set(item.members.map((m) => m.user.id))) byPerson[id] = (byPerson[id] ?? 0) + 1;
    }
  }
  return {
    ...combined, byNodeType, ...(input.includePersonSummary ? { byPerson } : {}),
    overdue: items.filter((x) => x.dueDate && x.dueDate < today && !['done', 'cancelled'].includes(x.status)),
    blocked: items.filter((x) => x.blocked && !['done', 'cancelled'].includes(x.status)),
  };
}
