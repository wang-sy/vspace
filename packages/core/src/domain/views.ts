// 把数据库记录组装成对外的 DTO。所有关联数据批量读取，避免 N+1 查询。
import type { Comment as CommentRow, Idea, Requirement, Task, Topic as TopicRow } from '@prisma/client';
import type {
  Comment,
  IdeaSummary,
  NodeRef,
  RequirementSummary,
  StatusPeriod,
  TagRef,
  TaskSummary,
  Topic,
  TopicRef,
  UserRef,
} from '../contracts/dto.ts';
import {
  IDEA_CLOSED,
  REQUIREMENT_CLOSED,
  TASK_CLOSED,
  type IdeaStatus,
  type NodeType,
  type Priority,
  type RequirementStatus,
  type RequirementType,
  type TaskStatus,
  type TaskType,
  type Via,
} from '../contracts/enums.ts';
import { classifyLink, extractUrls } from '../contracts/links.ts';
import type { Tx } from '../db.ts';
import { parseEvent } from './journal.ts';
import { displayClientName, isRestrictedClient } from './context.ts';
import { requirementClosedAt } from './closure.ts';
import { activityPageIds, type BusinessActivity, compareActivity, requirementActivities, taskActivities } from './business-activity.ts';
import { loadMembers } from './members.ts';
import { findNodeRefs } from './refs.ts';

export const iso = (date: Date) => date.toISOString();
export const isoOrNull = (date: Date | null) => (date ? date.toISOString() : null);

const unique = <T>(values: (T | null | undefined)[]) =>
  [...new Set(values.filter((v): v is T => v !== null && v !== undefined))];

export async function loadUsers(tx: Tx, ids: (string | null | undefined)[]) {
  const users = await tx.user.findMany({
    where: { id: { in: unique(ids) } },
    select: { id: true, name: true, avatarUrl: true },
  });
  const map = new Map<string, UserRef>(users.map((u) => [u.id, u]));
  return (id: string | null | undefined): UserRef | null => (id ? (map.get(id) ?? null) : null);
}

export async function loadTags(tx: Tx, nodeType: NodeType, ids: string[]) {
  const assignments = await tx.tagAssignment.findMany({
    where: { nodeType, nodeId: { in: ids } },
  });
  const tags = await tx.tag.findMany({
    where: { id: { in: unique(assignments.map((a) => a.tagId)) } },
    select: { id: true, name: true, color: true },
    orderBy: { name: 'asc' },
  });
  const byId = new Map(tags.map((t) => [t.id, t]));
  const result = new Map<string, TagRef[]>();
  for (const a of assignments) {
    const tag = byId.get(a.tagId);
    if (!tag) continue;
    result.set(a.nodeId, [...(result.get(a.nodeId) ?? []), tag]);
  }
  return (id: string) => result.get(id) ?? [];
}

async function loadTopicRefs(tx: Tx, ids: (string | null)[]) {
  const topics = await tx.topic.findMany({
    where: { id: { in: unique(ids) } },
    select: { id: true, name: true },
  });
  const map = new Map<string, TopicRef>(topics.map((t) => [t.id, t]));
  return (id: string | null) => (id ? (map.get(id) ?? null) : null);
}

const blockedFields = (row: { blocked: boolean; blockedReason: string | null; blockedAt: Date | null }) => ({
  blocked: row.blocked,
  blockedReason: row.blocked ? row.blockedReason : null,
  blockedAt: row.blocked ? isoOrNull(row.blockedAt) : null,
});

export async function requirementSummaryPage(tx: Tx, activity: ReadonlyMap<string, BusinessActivity>, offset: number, limit: number) {
  const ids = activityPageIds(activity, offset, limit);
  if (!ids.length) return [];
  const rows = await tx.requirement.findMany({ where: { id: { in: ids } } });
  return (await toRequirementSummaries(tx, rows, activity)).sort(compareActivity);
}

export async function toRequirementSummaries(
  tx: Tx,
  rows: Requirement[],
  knownActivity?: ReadonlyMap<string, BusinessActivity>,
): Promise<RequirementSummary[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [members, topic, tags, taskGroups, statusEvents, activities] = await Promise.all([
    loadMembers(tx, 'requirement', ids),
    loadTopicRefs(tx, rows.map((r) => r.topicId)),
    loadTags(tx, 'requirement', ids),
    tx.task.groupBy({
      by: ['requirementId', 'status'],
      where: { requirementId: { in: ids } },
      _count: { _all: true },
    }),
    tx.comment.findMany({ where: { nodeType: 'requirement', nodeId: { in: rows.filter((r) => REQUIREMENT_CLOSED.includes(r.status as RequirementStatus)).map((r) => r.id) }, kind: 'system' }, orderBy: { createdAt: 'desc' } }),
    knownActivity ?? requirementActivities(tx, rows),
  ]);
  const closureEvents = new Map<string, typeof statusEvents>();
  for (const entry of statusEvents) {
    const entries = closureEvents.get(entry.nodeId) ?? [];
    entries.push(entry);
    closureEvents.set(entry.nodeId, entries);
  }
  const counts = new Map<string, { total: number; done: number; open: number }>();
  for (const group of taskGroups) {
    if (!group.requirementId) continue;
    const entry = counts.get(group.requirementId) ?? { total: 0, done: 0, open: 0 };
    const n = group._count._all;
    entry.total += n;
    if (group.status === 'done') entry.done += n;
    if (!TASK_CLOSED.includes(group.status as TaskStatus)) entry.open += n;
    counts.set(group.requirementId, entry);
  }
  return rows.map((r) => ({
    id: r.id,
    ...activities.get(r.id),
    title: r.title,
    type: r.type as RequirementType,
    priority: r.priority as Priority,
    status: r.status as RequirementStatus,
    topic: topic(r.topicId),
    members: members(r.id),
    owners: members(r.id).filter((m) => m.duty === 'owner').map((m) => m.user),
    owner: members(r.id).find((m) => m.duty === 'owner')?.user ?? null,
    tags: tags(r.id),
    plannedStartDate: r.plannedStartDate,
    dueDate: r.dueDate,
    delayCount: r.delayCount,
    taskCounts: counts.get(r.id) ?? { total: 0, done: 0, open: 0 },
    ...blockedFields(r),
    createdAt: iso(r.createdAt),
    lastActivityAt: iso(r.lastActivityAt),
    actualDoneAt: isoOrNull(r.actualDoneAt),
    actualStartAt: isoOrNull(r.actualStartAt),
    closedAt: isoOrNull(requirementClosedAt(r, closureEvents.get(r.id) ?? [])),
  }));
}

export async function toTaskSummaries(tx: Tx, rows: Task[], knownActivity?: ReadonlyMap<string, BusinessActivity>): Promise<TaskSummary[]> {
  if (!rows.length) return [];
  const requirements = await tx.requirement.findMany({
    where: { id: { in: unique(rows.map((t) => t.requirementId)) } },
    select: { id: true, title: true, status: true, topicId: true },
  });
  const requirementById = new Map(requirements.map((r) => [r.id, r]));
  const effectiveTopicId = (t: Task) =>
    t.requirementId ? (requirementById.get(t.requirementId)?.topicId ?? null) : t.topicId;
  const [members, topic, tags, statusEvents, activities] = await Promise.all([
    loadMembers(tx, 'task', rows.map((t) => t.id)),
    loadTopicRefs(tx, rows.map(effectiveTopicId)),
    loadTags(tx, 'task', rows.map((t) => t.id)),
    tx.comment.findMany({ where: { nodeType: 'task', nodeId: { in: rows.filter((t) => TASK_CLOSED.includes(t.status as TaskStatus)).map((t) => t.id) }, kind: 'system' } }),
    knownActivity ?? taskActivities(tx, rows),
  ]);
  const closureEvents = new Map<string, typeof statusEvents>();
  for (const entry of statusEvents) {
    const entries = closureEvents.get(entry.nodeId) ?? [];
    entries.push(entry);
    closureEvents.set(entry.nodeId, entries);
  }
  return rows.map((t) => {
    const requirement = t.requirementId ? requirementById.get(t.requirementId) : undefined;
    return {
      id: t.id,
      ...activities.get(t.id),
      title: t.title,
      type: t.type as TaskType,
      priority: t.priority as Priority,
      status: t.status as TaskStatus,
      requirement: requirement
        ? { type: 'requirement', id: requirement.id, title: requirement.title, status: requirement.status }
        : null,
      topic: topic(effectiveTopicId(t)),
      members: members(t.id),
      assignees: members(t.id).filter((m) => m.duty === 'owner').map((m) => m.user),
      reviewers: members(t.id).filter((m) => m.duty === 'reviewer').map((m) => m.user),
      assignee: members(t.id).find((m) => m.duty === 'owner')?.user ?? null,
      reviewer: members(t.id).find((m) => m.duty === 'reviewer')?.user ?? null,
      tags: tags(t.id),
      plannedStartDate: t.plannedStartDate,
      dueDate: t.dueDate,
      ...blockedFields(t),
      createdAt: iso(t.createdAt),
      lastActivityAt: iso(t.lastActivityAt),
      closedAt: isoOrNull(requirementClosedAt(t, closureEvents.get(t.id) ?? [])),
    };
  });
}

export async function toIdeaSummaries(tx: Tx, rows: Idea[]): Promise<IdeaSummary[]> {
  const ids = rows.map((i) => i.id);
  const [user, tags, commentGroups] = await Promise.all([
    loadUsers(tx, rows.map((i) => i.proposerId)),
    loadTags(tx, 'idea', ids),
    tx.comment.groupBy({
      by: ['nodeId'],
      where: { nodeType: 'idea', nodeId: { in: ids }, kind: 'user', retracted: false },
      _count: { _all: true },
    }),
  ]);
  const commentCount = new Map(commentGroups.map((g) => [g.nodeId, g._count._all]));
  return rows.map((i) => ({
    id: i.id,
    title: i.title,
    status: i.status as IdeaStatus,
    proposer: user(i.proposerId),
    tags: tags(i.id),
    commentCount: commentCount.get(i.id) ?? 0,
    createdAt: iso(i.createdAt),
    lastActivityAt: iso(i.lastActivityAt),
  }));
}

export async function toTopics(tx: Tx, rows: TopicRow[]): Promise<Topic[]> {
  const ids = rows.map((t) => t.id);
  const openRequirementWhere = {
    topicId: { in: ids },
    status: { notIn: [...REQUIREMENT_CLOSED] },
  };
  const [user, requirements, directTasks, mergedInto] = await Promise.all([
    loadUsers(tx, rows.map((t) => t.ownerId)),
    tx.requirement.findMany({
      where: openRequirementWhere,
      select: { id: true, topicId: true, blocked: true },
    }),
    tx.task.findMany({
      where: { topicId: { in: ids }, requirementId: null, status: { notIn: [...TASK_CLOSED] } },
      select: { topicId: true, blocked: true },
    }),
    loadTopicRefs(tx, rows.map((t) => t.mergedIntoId)),
  ]);
  const requirementTopic = new Map(requirements.map((r) => [r.id, r.topicId]));
  const requirementTasks = await tx.task.findMany({
    where: { requirementId: { in: [...requirementTopic.keys()] }, status: { notIn: [...TASK_CLOSED] } },
    select: { requirementId: true, blocked: true },
  });
  const counts = new Map(ids.map((id) => [id, { activeRequirements: 0, blocked: 0, openTasks: 0 }]));
  for (const r of requirements) {
    const entry = r.topicId ? counts.get(r.topicId) : undefined;
    if (!entry) continue;
    entry.activeRequirements += 1;
    if (r.blocked) entry.blocked += 1;
  }
  const tasks = [
    ...directTasks,
    ...requirementTasks.map((t) => ({
      topicId: t.requirementId ? (requirementTopic.get(t.requirementId) ?? null) : null,
      blocked: t.blocked,
    })),
  ];
  for (const t of tasks) {
    const entry = t.topicId ? counts.get(t.topicId) : undefined;
    if (!entry) continue;
    entry.openTasks += 1;
    if (t.blocked) entry.blocked += 1;
  }
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    owner: user(t.ownerId),
    chatId: t.chatId,
    archived: t.archived,
    mergedInto: mergedInto(t.mergedIntoId),
    counts: counts.get(t.id) ?? { activeRequirements: 0, blocked: 0, openTasks: 0 },
    createdAt: iso(t.createdAt),
    lastActivityAt: iso(t.lastActivityAt),
  }));
}

export interface CommentViewOptions {
  /** 当前查看者；用于判断"有新回复"。 */
  viewerId?: string;
  /** 查看者上次打开该节点的时间。 */
  lastViewedAt?: Date | null;
  /** 是否把回复折叠到顶层评论下。 */
  threaded?: boolean;
}

/** 组装评论：作者、所属节点、链接卡片，以及（可选）回复折叠。 */
export async function toComments(
  tx: Tx,
  rows: CommentRow[],
  options: CommentViewOptions = {},
): Promise<Comment[]> {
  const [user, nodes] = await Promise.all([
    loadUsers(
      tx,
      rows.flatMap((c) => [c.authorId, c.actorId]),
    ),
    findNodeRefs(
      tx,
      rows.map((c) => ({ type: c.nodeType as NodeType, id: c.nodeId })),
    ),
  ]);
  const fallbackNode = (c: CommentRow): NodeRef => ({
    type: c.nodeType as NodeType,
    id: c.nodeId,
    title: '',
    status: null,
  });

  const views: Comment[] = rows.map((c) => {
    const restricted = isRestrictedClient(c.clientName);
    const urls = c.retracted || restricted ? [] : [...new Set([...(JSON.parse(c.links) as string[]), ...extractUrls(c.body)])];
    return {
      id: c.id,
      node: nodes.get(`${c.nodeType}:${c.nodeId}`) ?? fallbackNode(c),
      parentId: c.parentId,
      kind: c.kind as 'user' | 'system',
      restrictedSource: restricted,
      author: restricted ? null : user(c.authorId),
      actor: restricted ? null : user(c.actorId),
      via: c.via as Via,
      clientName: restricted ? null : displayClientName(c.clientName),
      body: c.retracted ? '' : restricted ? '历史来源 · 来源受限' : c.body,
      links: urls.map(classifyLink),
      event: restricted ? null : parseEvent(c.event),
      resolved: c.resolved,
      retracted: c.retracted,
      edited: c.editedAt !== null,
      createdAt: iso(c.createdAt),
      replies: [],
      hasNewReplies: false,
    };
  });
  if (!options.threaded) return views;

  const top = views.filter((v) => !v.parentId);
  const byId = new Map(top.map((v) => [v.id, v]));
  for (const reply of views.filter((v) => v.parentId)) {
    const parent = reply.parentId ? byId.get(reply.parentId) : undefined;
    if (parent) parent.replies.push(reply);
    else top.push(reply);
  }
  if (options.lastViewedAt !== undefined) {
    const since = options.lastViewedAt?.getTime() ?? 0;
    for (const v of top) {
      v.hasNewReplies = v.replies.some(
        (r) => new Date(r.createdAt).getTime() > since && r.author?.id !== options.viewerId,
      );
    }
  }
  return top;
}

/** 从系统评论里还原状态流转，计算每个状态的进入时间和停留时长。 */
export async function statusHistory(
  tx: Tx,
  type: NodeType,
  node: { id: string; status: string; createdAt: Date; createdById: string },
): Promise<StatusPeriod[]> {
  const events = await tx.comment.findMany({
    where: { nodeType: type, nodeId: node.id, kind: 'system' },
    orderBy: { createdAt: 'asc' },
    select: { event: true, actorId: true, createdAt: true, clientName: true, via: true },
  });
  const importedCreation = events.some(e => isRestrictedClient(e.clientName) && parseEvent(e.event)?.kind === 'created');
  const transitions: { from: string; to: string; at: Date; by: string | null }[] = [];
  for (const e of events) {
    if (isRestrictedClient(e.clientName)) continue;
    const event = parseEvent(e.event);
    if (event?.kind !== 'changed') continue;
    const change = event.changes.find((c) => c.field === 'status');
    if (change && typeof change.from === 'string' && typeof change.to === 'string') {
      transitions.push({ from: change.from, to: change.to, at: e.createdAt, by: e.actorId });
    }
  }
  const user = await loadUsers(tx, [node.createdById, ...transitions.map((t) => t.by)]);
  const periods: StatusPeriod[] = importedCreation ? [] : [
    {
      status: transitions[0]?.from ?? node.status,
      enteredAt: iso(node.createdAt),
      by: user(node.createdById),
      durationSeconds: null,
    },
  ];
  for (const t of transitions) {
    periods.push({ status: t.to, enteredAt: iso(t.at), by: user(t.by), durationSeconds: null });
  }
  for (let i = 0; i < periods.length - 1; i += 1) {
    const current = periods[i];
    const next = periods[i + 1];
    if (current && next) {
      current.durationSeconds = Math.round(
        (new Date(next.enteredAt).getTime() - new Date(current.enteredAt).getTime()) / 1000,
      );
    }
  }
  return periods;
}

export const isIdeaClosed = (status: string) => IDEA_CLOSED.includes(status as IdeaStatus);
