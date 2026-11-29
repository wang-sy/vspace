import { randomUUID } from 'node:crypto';
import type { EntityManager, Database } from './db/index.js';
import {
  Node,
  Comment,
  CommentVersion,
  Outbox,
  Tag,
  TagChange,
  NodeTag,
  Link,
  IdeaSource,
} from './db/entities.js';
import { nodeInput, nodeUpdate, commentInput, tagInput, type Actor } from './schema.js';

type Kind = 'topic' | 'idea' | 'requirement' | 'task';
const statuses: Record<Kind, string[]> = {
  topic: ['active'],
  idea: ['待讨论', '讨论中', '已有结论', '已转需求', '已关闭'],
  requirement: [
    '待排期',
    '待开始',
    '进行中',
    '验收中',
    '待上线',
    '灰度中',
    '已完成',
    '已暂停',
    '已取消',
  ],
  task: ['待开始', '进行中', '待验收', '验收中', '已完成', '已取消'],
};
const defaults: Record<Kind, string> = {
  topic: 'active',
  idea: '待讨论',
  requirement: '待排期',
  task: '待开始',
};
const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);
const id = () => randomUUID();
export class DomainError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export class Service {
  constructor(private orm: Database) {}
  private async node(em: EntityManager, nodeId: string, kind?: Kind) {
    const n = await em.findOne(Node, { id: nodeId });
    if (!n || (kind && n.kind !== kind)) throw new DomainError('Node not found', 404);
    return n;
  }
  private async activity(em: EntityManager, n: Node, at: Date) {
    n.lastActivityAt = at;
    if (n.kind === 'task' && n.requirementId) {
      const req = await this.node(em, n.requirementId, 'requirement');
      req.lastActivityAt = at;
      if (req.topicId) (await this.node(em, req.topicId, 'topic')).lastActivityAt = at;
    } else if (n.topicId) (await this.node(em, n.topicId, 'topic')).lastActivityAt = at;
  }
  private async comment(
    em: EntityManager,
    n: Node,
    actor: Actor,
    content: string,
    options: Partial<Comment> = {},
  ) {
    const at = now();
    const c = em.create(Comment, {
      id: id(),
      nodeId: n.id,
      nodeKind: n.kind,
      authorId: actor.id,
      source: actor.source,
      content,
      links: [],
      mentions: [],
      decision: false,
      decisionBy: [],
      resolved: false,
      retracted: false,
      system: false,
      createdAt: at,
      createdBy: actor.id,
      updatedAt: at,
      updatedBy: actor.id,
      lastActivityAt: at,
      ...options,
    });
    em.persist(c);
    em.persist(em.create(Outbox, { id: id(), commentId: c.id, createdAt: at, attempts: 0 }));
    await this.activity(em, n, at);
    return c;
  }
  private async change(
    em: EntityManager,
    n: Node,
    actor: Actor,
    field: string,
    oldValue: unknown,
    newValue: unknown,
    reason?: string,
    initial = false,
  ) {
    await this.comment(
      em,
      n,
      actor,
      `${field}: ${String(oldValue ?? '')} → ${String(newValue ?? '')}`,
      {
        system: true,
        authorId: 'system',
        payload: {
          field,
          oldValue: oldValue ?? null,
          newValue: newValue ?? null,
          actor: actor.id,
          source: actor.source,
          reason: reason ?? null,
          initial,
        },
      },
    );
  }
  private validate(n: Node) {
    if (!statuses[n.kind as Kind]?.includes(n.status)) throw new DomainError('Invalid status');
    if (!n.title.trim()) throw new DomainError('Title is required');
    if (n.kind === 'requirement' && n.type && !['产品需求', '技术需求', 'Bug'].includes(n.type))
      throw new DomainError('Invalid requirement type');
    if (n.kind === 'task' && n.type && !['任务', 'Bug'].includes(n.type))
      throw new DomainError('Invalid task type');
    if (n.blocked && !n.blockedReason?.trim()) throw new DomainError('Blocked reason is required');
    if (n.kind === 'idea' && ['已有结论', '已关闭'].includes(n.status) && !n.conclusion?.trim())
      throw new DomainError('Conclusion is required');
  }
  private async apply(
    em: EntityManager,
    n: Node,
    actor: Actor,
    patch: Record<string, unknown>,
    reason?: string,
    initial = false,
  ) {
    const at = now();
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'reason' || key === 'excludedTaskIds' || value === undefined) continue;
      const obj = n as unknown as Record<string, unknown>;
      const previous = obj[key];
      if (JSON.stringify(previous ?? null) === JSON.stringify(value ?? null)) continue;
      if (key === 'status' && n.kind === 'requirement' && value === '已暂停')
        n.previousStatus = n.status;
      if (
        key === 'planEnd' &&
        n.kind === 'requirement' &&
        typeof previous === 'string' &&
        typeof value === 'string' &&
        value > previous
      )
        n.delayCount++;
      obj[key] = value;
      // Capture the reason with the transition, so later unblocking or editing the
      // reason cannot change the meaning of an earlier activity entry.
      const eventReason = key === 'blocked' && value === true && typeof patch.blockedReason === 'string'
        ? patch.blockedReason
        : reason;
      await this.change(em, n, actor, key, previous, value, eventReason, initial);
    }
    if (n.status === '进行中' && !n.actualStart) n.actualStart = at;
    if (n.status === '已完成' && !n.actualEnd) n.actualEnd = at;
    n.searchText = (n.title + ' ' + (n.description ?? '')).toLowerCase();
    n.updatedAt = at;
    n.updatedBy = actor.id;
    this.validate(n);
  }
  private async advance(em: EntityManager, task: Node, actor: Actor) {
    if (!task.requirementId) return;
    const req = await this.node(em, task.requirementId, 'requirement');
    const tasks = await em.find(Node, { kind: 'task', requirementId: req.id });
    let next: string | undefined;
    if (task.status === '进行中' && ['待排期', '待开始', '验收中'].includes(req.status))
      next = '进行中';
    else if (
      req.status === '进行中' &&
      tasks.some((t) => t.status !== '已取消') &&
      tasks.filter((t) => t.status !== '已取消').every((t) => t.status === '已完成')
    )
      next = '验收中';
    if (next)
      await this.apply(
        em,
        req,
        actor,
        { status: next },
        `任务「${task.title}」状态变化自动触发`,
      );
  }
  private async replaceTags(em: EntityManager, n: Node, tagIds: string[], actor: Actor, initial = false) {
    if (n.kind === 'topic') throw new DomainError('Topic cannot have tags');
    const unique = [...new Set(tagIds)];
    for (const tagId of unique) {
      const tag = await em.findOne(Tag, { id: tagId });
      if (!tag || tag.archived) throw new DomainError('Tag not available');
    }
    const refs = await em.find(NodeTag, { nodeId: n.id });
    for (const ref of refs)
      if (ref.active && !unique.includes(ref.tagId)) {
        ref.active = false;
        await this.change(em, n, actor, 'tags', ref.tagId, null);
      }
    for (const tagId of unique) {
      let ref = refs.find((r) => r.tagId === tagId);
      if (!ref) {
        ref = em.create(NodeTag, { id: id(), nodeId: n.id, tagId, active: true });
        em.persist(ref);
        await this.change(em, n, actor, 'tags', null, tagId, undefined, initial);
      } else if (!ref.active) {
        ref.active = true;
        await this.change(em, n, actor, 'tags', null, tagId, undefined, initial);
      }
    }
  }
  async create(kind: Kind, input: unknown, actor: Actor) {
    const data = nodeInput.parse(input);
    const tagIds = data.tagIds;
    delete data.tagIds;
    if (kind === 'idea' && !data.ownerId) data.ownerId = actor.id;
    if (
      kind === 'requirement' &&
      ['已暂停', '已取消'].includes(data.status ?? '') &&
      !data.reason?.trim()
    )
      throw new DomainError('Reason is required');
    if (kind === 'requirement' || kind === 'task') {
      data.priority ??= 'P2';
      data.type ??= kind === 'task' ? '任务' : '产品需求';
    }
    return this.orm.em.transactional(async (em) => {
      const at = now();
      const n = em.create(Node, {
        id: id(),
        kind,
        title: data.title,
        status: data.status ?? defaults[kind],
        participantIds: [],
        blocked: false,
        delayCount: 0,
        archived: false,
        createdAt: at,
        createdBy: actor.id,
        source: actor.source,
        updatedAt: at,
        updatedBy: actor.id,
        lastActivityAt: at,
      });
      em.persist(n);
      if (kind === 'task' && data.requirementId) {
        const r = await this.node(em, data.requirementId, 'requirement');
        data.topicId = r.topicId ?? null;
      }
      if (data.topicId) await this.node(em, data.topicId, 'topic');
      await this.change(em, n, actor, 'created', null, null);
      await this.apply(em, n, actor, data, data.reason, true);
      if (tagIds) await this.replaceTags(em, n, tagIds, actor, true);
      if (n.status === '进行中') n.actualStart = at;
      if (n.status === '已完成') n.actualEnd = at;
      if (kind === 'idea' && n.conclusion)
        await this.comment(em, n, actor, n.conclusion, {
          decision: true,
          decisionAt: now(),
          decisionBy: [actor.id],
        });
      if (kind === 'requirement' && n.status === '已取消')
        await this.comment(em, n, actor, data.reason!, {
          decision: true,
          decisionAt: now(),
          decisionBy: [actor.id],
        });
      if (kind === 'task') {
        await em.flush();
        await this.advance(em, n, actor);
      }
      return n;
    });
  }
  async update(kind: Kind, nodeId: string, input: unknown, actor: Actor) {
    const data = nodeUpdate.parse(input);
    const tagIds = data.tagIds;
    delete data.tagIds;
    return this.orm.em.transactional(async (em) => {
      const n = await this.node(em, nodeId, kind);
      const oldStatus = n.status;
      const oldConclusion = n.conclusion;
      if (kind === 'task') {
        const reqId = data.requirementId === undefined ? n.requirementId : data.requirementId;
        if (reqId) {
          const req = await this.node(em, reqId, 'requirement');
          data.topicId = req.topicId ?? null;
        }
      }
      if (data.topicId) await this.node(em, data.topicId, 'topic');
      if (
        kind === 'requirement' &&
        ['已暂停', '已取消'].includes(data.status ?? '') &&
        !data.reason?.trim()
      )
        throw new DomainError('Reason is required');
      if (kind === 'requirement' && oldStatus === '已暂停' && data.status === '恢复')
        data.status = n.previousStatus ?? '进行中';
      await this.apply(em, n, actor, data, data.reason);
      if (tagIds) await this.replaceTags(em, n, tagIds, actor);
      if (kind === 'requirement' && data.topicId !== undefined) {
        const tasks = await em.find(Node, { kind: 'task', requirementId: n.id });
        for (const task of tasks)
          await this.apply(em, task, actor, { topicId: data.topicId }, '跟随需求');
      }
      if (kind === 'requirement' && n.status === '已取消' && oldStatus !== n.status) {
        const tasks = await em.find(Node, { kind: 'task', requirementId: n.id });
        for (const t of tasks)
          if (!['已完成', '已取消'].includes(t.status) && !data.excludedTaskIds?.includes(t.id))
            await this.apply(em, t, actor, { status: '已取消' }, data.reason);
        await this.comment(em, n, actor, data.reason!, {
          decision: true,
          decisionAt: now(),
          decisionBy: [actor.id],
        });
      }
      if (kind === 'idea' && n.conclusion && n.conclusion !== oldConclusion)
        await this.comment(em, n, actor, n.conclusion, {
          decision: true,
          decisionAt: now(),
          decisionBy: [actor.id],
        });
      if (kind === 'task') {
        await em.flush();
        await this.advance(em, n, actor);
      }
      return n;
    });
  }
  async addComment(input: unknown, actor: Actor) {
    const data = commentInput.parse(input);
    return this.orm.em.transactional(async (em) => {
      const n = await this.node(em, data.node.id, data.node.kind);
      let parentId = data.parentId;
      if (parentId) {
        const p = await em.findOne(Comment, { id: parentId, nodeId: n.id });
        if (!p) throw new DomainError('Parent comment not found', 404);
        parentId = p.parentId ?? p.id;
      }
      const detected = data.content.match(/https?:\/\/[^\s<>]+/g) ?? [];
      const links = [
        ...new Set([
          ...data.links,
          ...detected.map((url) => url.replace(/[.,!?;，。！？；）)]+$/, '')),
        ]),
      ];
      return this.comment(em, n, actor, data.content, {
        parentId,
        links,
        mentions: data.mentions,
        decision: data.decision,
        decisionAt: data.decision
          ? data.decisionAt
            ? new Date(data.decisionAt)
            : now()
          : undefined,
        decisionBy: data.decision ? (data.decisionBy ?? [actor.id]) : [],
      });
    });
  }
  async editComment(commentId: string, actor: Actor, content?: string) {
    return this.orm.em.transactional(async (em) => {
      const c = await em.findOne(Comment, { id: commentId });
      if (!c) throw new DomainError('Comment not found', 404);
      if (c.system || c.authorId !== actor.id || c.retracted)
        throw new DomainError('Cannot edit comment', 403);
      em.persist(
        em.create(CommentVersion, {
          id: id(),
          commentId,
          content: c.content,
          at: now(),
          actorId: actor.id,
        }),
      );
      if (content === undefined) c.retracted = true;
      else c.content = content;
      c.updatedAt = now();
      c.updatedBy = actor.id;
      await this.activity(em, await this.node(em, c.nodeId), c.updatedAt);
      return c;
    });
  }
  async tag(input: unknown, actor: Actor) {
    const data = tagInput.parse(input);
    return this.orm.em.transactional(async (em) => {
      const at = now();
      const t = em.create(Tag, {
        id: id(),
        ...data,
        archived: false,
        createdAt: at,
        createdBy: actor.id,
        source: actor.source,
        updatedAt: at,
        updatedBy: actor.id,
        lastActivityAt: at,
      });
      em.persist(t);
      em.persist(
        em.create(TagChange, {
          id: id(),
          tagId: t.id,
          action: 'create',
          payload: data,
          actorId: actor.id,
          source: actor.source,
          at,
        }),
      );
      return t;
    });
  }
  async link(a: string, b: string, actor: Actor, active = true) {
    if (a === b) throw new DomainError('Cannot link a node to itself');
    return this.orm.em.transactional(async (em) => {
      const left = await this.node(em, a);
      const right = await this.node(em, b);
      if (left.kind === 'topic' || right.kind === 'topic')
        throw new DomainError('Topics cannot be linked');
      const [leftId, rightId] = [a, b].sort() as [string, string];
      let link = await em.findOne(Link, { leftId, rightId });
      if (!link) {
        if (!active) throw new DomainError('Link not found', 404);
        link = em.create(Link, { id: id(), leftId, rightId, active });
        em.persist(link);
      } else link.active = active;
      await this.change(em, left, actor, 'link', active ? null : b, active ? b : null);
      await this.change(em, right, actor, 'link', active ? null : a, active ? a : null);
      return link;
    });
  }
  async get(kind: Kind, nodeId: string) {
    const em = this.orm.em.fork();
    const n = await this.node(em, nodeId, kind);
    const tasks =
      kind === 'requirement' ? await em.find(Node, { kind: 'task', requirementId: nodeId }) : [];
    const comments = await em.find(
      Comment,
      { nodeId: { $in: [nodeId, ...tasks.map((t) => t.id)] } },
      { orderBy: { createdAt: 'asc' } },
    );
    const links = await em.find(Link, { active: true, $or: [{ leftId: n.id }, { rightId: n.id }] });
    const relatedIds = links.map((l) => (l.leftId === n.id ? l.rightId : l.leftId));
    const related = await em.find(Node, { id: { $in: relatedIds } });
    const sources =
      n.kind === 'idea'
        ? await em.find(IdeaSource, { ideaId: n.id })
        : n.kind === 'requirement'
          ? await em.find(IdeaSource, { requirementId: n.id })
          : [];
    const tags = await em.find(NodeTag, { nodeId: n.id, active: true });
    const sourceNodes = await em.find(Node, {
      id: { $in: sources.map((s) => (kind === 'idea' ? s.requirementId : s.ideaId)) },
    });
    const versions = await em.find(
      CommentVersion,
      { commentId: { $in: comments.map((c) => c.id) } },
      { orderBy: { at: 'asc' } },
    );
    return {
      node: n,
      tasks,
      comments,
      commentVersions: versions,
      related,
      sources,
      sourceNodes,
      tags,
      unfinishedTasks: tasks.filter((t) => !['已完成', '已取消'].includes(t.status)).length,
    };
  }
  async list(kind: Kind, filters: Record<string, string> = {}): Promise<Node[]> {
    const em = this.orm.em.fork();
    const all = await em.find(Node, { kind });
    const tags = filters.tags ? filters.tags.split(',').filter(Boolean) : [];
    const taggedIds = tags.length ? new Set((await this.byTags(tags)).map((n) => n.id)) : undefined;
    const includeClosed = filters.includeClosed === 'true';
    const ignored = new Set([
      'includeClosed',
      'tags',
      'createdFrom',
      'createdTo',
      'planEndFrom',
      'planEndTo',
    ]);
    return all.filter((n) => {
      if (!includeClosed && (n.archived || ['已取消', '已关闭'].includes(n.status))) return false;
      if (taggedIds && !taggedIds.has(n.id)) return false;
      if (filters.createdFrom && n.createdAt.toISOString() < filters.createdFrom) return false;
      if (
        filters.createdTo &&
        n.createdAt.toISOString().slice(0, 10) > filters.createdTo.slice(0, 10)
      )
        return false;
      if (filters.planEndFrom && (!n.planEnd || n.planEnd < filters.planEndFrom)) return false;
      if (filters.planEndTo && (!n.planEnd || n.planEnd > filters.planEndTo)) return false;
      return Object.entries(filters)
        .filter(([key]) => !ignored.has(key))
        .every(([key, value]) => {
          const v = (n as unknown as Record<string, unknown>)[key];
          if (Array.isArray(v)) return v.includes(value);
          return value === 'none' || value === '无' ? v == null : String(v) === value;
        });
    });
  }
  async history(nodeId: string, field?: string) {
    const rows = await this.orm.em
      .fork()
      .find(Comment, { nodeId, system: true }, { orderBy: { createdAt: 'asc' } });
    return field
      ? rows.filter((c) => (c.payload as { field?: string } | undefined)?.field === field)
      : rows;
  }
  async convertIdea(ideaId: string, input: unknown, actor: Actor) {
    const data = nodeInput.parse(input);
    return this.orm.em.transactional(async (em) => {
      const idea = await this.node(em, ideaId, 'idea');
      if (data.topicId) await this.node(em, data.topicId, 'topic');
      const at = now();
      const req = em.create(Node, {
        id: id(),
        kind: 'requirement',
        title: data.title,
        status: data.status ?? defaults.requirement,
        participantIds: [],
        blocked: false,
        delayCount: 0,
        archived: false,
        createdAt: at,
        createdBy: actor.id,
        source: actor.source,
        updatedAt: at,
        updatedBy: actor.id,
        lastActivityAt: at,
      });
      data.priority ??= 'P2';
      data.type ??= '产品需求';
      em.persist(req);
      await this.apply(em, req, actor, data, data.reason);
      em.persist(em.create(IdeaSource, { id: id(), ideaId, requirementId: req.id }));
      await this.apply(em, idea, actor, { status: '已转需求' }, '转成需求');
      await this.change(em, idea, actor, 'requirement', null, req.id);
      return req;
    });
  }
  async updateTag(
    tagId: string,
    patch: { name?: string; color?: string; description?: string; archived?: boolean },
    actor: Actor,
  ) {
    return this.orm.em.transactional(async (em) => {
      const t = await em.findOne(Tag, { id: tagId });
      if (!t) throw new DomainError('Tag not found', 404);
      const changes: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(patch)) {
        const obj = t as unknown as Record<string, unknown>;
        if (obj[key] !== value) {
          changes[key] = { old: obj[key] ?? null, new: value };
          obj[key] = value;
        }
      }
      const at = now();
      t.updatedAt = at;
      t.lastActivityAt = at;
      t.updatedBy = actor.id;
      em.persist(
        em.create(TagChange, {
          id: id(),
          tagId,
          action: 'update',
          payload: changes,
          actorId: actor.id,
          source: actor.source,
          at,
        }),
      );
      return t;
    });
  }
  async setTag(nodeId: string, tagId: string, active: boolean, actor: Actor) {
    return this.orm.em.transactional(async (em) => {
      const n = await this.node(em, nodeId);
      const tag = await em.findOne(Tag, { id: tagId });
      if (n.kind === 'topic' || !tag || (tag.archived && active))
        throw new DomainError('Tag not available');
      let ref = await em.findOne(NodeTag, { nodeId, tagId });
      if (ref) ref.active = active;
      else {
        ref = em.create(NodeTag, { id: id(), nodeId, tagId, active });
        em.persist(ref);
      }
      await this.change(em, n, actor, 'tags', active ? null : tagId, active ? tagId : null);
      return ref;
    });
  }
  async mergeTags(fromId: string, intoId: string, actor: Actor) {
    if (fromId === intoId) throw new DomainError('Cannot merge tag into itself');
    return this.orm.em.transactional(async (em) => {
      const from = await em.findOne(Tag, { id: fromId });
      const into = await em.findOne(Tag, { id: intoId });
      if (!from || !into || from.archived || into.archived)
        throw new DomainError('Active tags required');
      for (const ref of await em.find(NodeTag, { tagId: fromId, active: true })) {
        ref.active = false;
        const existing = await em.findOne(NodeTag, { nodeId: ref.nodeId, tagId: intoId });
        if (existing) existing.active = true;
        else
          em.persist(
            em.create(NodeTag, { id: id(), nodeId: ref.nodeId, tagId: intoId, active: true }),
          );
        await this.change(
          em,
          await this.node(em, ref.nodeId),
          actor,
          'tags',
          fromId,
          intoId,
          '标签合并',
        );
      }
      const at = now();
      from.archived = true;
      from.mergedInto = intoId;
      from.updatedAt = at;
      from.lastActivityAt = at;
      from.updatedBy = actor.id;
      em.persist(
        em.create(TagChange, {
          id: id(),
          tagId: fromId,
          action: 'merge',
          payload: { intoId },
          actorId: actor.id,
          source: actor.source,
          at,
        }),
      );
      return from;
    });
  }
  async markDecision(
    commentId: string,
    actor: Actor,
    options: {
      decision?: boolean;
      supersededBy?: string;
      decisionAt?: string;
      decisionBy?: string[];
    },
  ) {
    return this.orm.em.transactional(async (em) => {
      const c = await em.findOne(Comment, { id: commentId });
      if (!c) throw new DomainError('Comment not found', 404);
      if (options.supersededBy) {
        const next = await em.findOne(Comment, { id: options.supersededBy, decision: true });
        if (!c.decision || !next || c.id === next.id) throw new DomainError('Invalid replacement');
        c.supersededBy = next.id;
      }
      if (options.decision !== undefined) {
        c.decision = options.decision;
        c.decisionAt = c.decision
          ? options.decisionAt
            ? new Date(options.decisionAt)
            : now()
          : (null as unknown as undefined);
        c.decisionBy = c.decision ? (options.decisionBy ?? [c.authorId]) : [];
      }
      c.updatedAt = now();
      c.updatedBy = actor.id;
      await this.activity(em, await this.node(em, c.nodeId), c.updatedAt);
      return c;
    });
  }
  async resolveComment(commentId: string, resolved: boolean, actor: Actor) {
    return this.orm.em.transactional(async (em) => {
      const c = await em.findOne(Comment, { id: commentId });
      if (!c) throw new DomainError('Comment not found', 404);
      if (c.parentId) throw new DomainError('Only top-level comments can be resolved');
      c.resolved = resolved;
      c.updatedAt = now();
      c.updatedBy = actor.id;
      await this.activity(em, await this.node(em, c.nodeId), c.updatedAt);
      return c;
    });
  }
  async thread(commentId: string) {
    const em = this.orm.em.fork();
    const c = await em.findOne(Comment, { id: commentId });
    if (!c) throw new DomainError('Comment not found', 404);
    const root = c.parentId ?? c.id;
    return em.find(
      Comment,
      { $or: [{ id: root }, { parentId: root }] },
      { orderBy: { createdAt: 'asc' } },
    );
  }
  async tagHistory(tagId: string) {
    const em = this.orm.em.fork();
    if (!(await em.findOne(Tag, { id: tagId }))) throw new DomainError('Tag not found', 404);
    return em.find(TagChange, { tagId }, { orderBy: { at: 'asc' } });
  }
  async commentVersions(commentId: string) {
    const em = this.orm.em.fork();
    if (!(await em.findOne(Comment, { id: commentId })))
      throw new DomainError('Comment not found', 404);
    return em.find(CommentVersion, { commentId }, { orderBy: { at: 'asc' } });
  }
  async myItems(userId: string, includeClosed = false) {
    const em = this.orm.em.fork();
    const nodes = await em.find(Node, {});
    const open = (n: Node) => includeClosed || !['已完成', '已取消', '已关闭'].includes(n.status);
    return {
      requirements: nodes.filter(
        (n) => n.kind === 'requirement' && n.ownerId === userId && open(n),
      ),
      tasks: nodes.filter((n) => n.kind === 'task' && n.assigneeId === userId && open(n)),
      reviews: nodes.filter(
        (n) =>
          n.kind === 'task' &&
          n.reviewerId === userId &&
          (includeClosed || ['待验收', '验收中'].includes(n.status)),
      ),
      ideas: nodes.filter((n) => n.kind === 'idea' && n.ownerId === userId && open(n)),
    };
  }
  async tags(): Promise<(Tag & { usageCount: number })[]> {
    const em = this.orm.em.fork();
    const tags = await em.find(Tag, {});
    const refs = await em.find(NodeTag, { active: true });
    return tags.map((t) => ({ ...t, usageCount: refs.filter((r) => r.tagId === t.id).length }));
  }
  async byTags(tagIds: string[]): Promise<Node[]> {
    const em = this.orm.em.fork();
    const refs = await em.find(NodeTag, { tagId: { $in: tagIds }, active: true });
    const ids = [...new Set(refs.map((r) => r.nodeId))].filter((nodeId) =>
      tagIds.every((tagId) => refs.some((r) => r.nodeId === nodeId && r.tagId === tagId)),
    );
    return em.find(Node, { id: { $in: ids } });
  }
  async decisions(
    filters: {
      nodeId?: string;
      topicId?: string;
      tagId?: string;
      decisionBy?: string;
      from?: string;
      to?: string;
      q?: string;
    } = {},
  ) {
    const em = this.orm.em.fork();
    const rows = await em.find(Comment, { decision: true }, { orderBy: { decisionAt: 'desc' } });
    let ids: string[] | undefined;
    if (filters.topicId)
      ids = (
        await em.find(Node, { $or: [{ id: filters.topicId }, { topicId: filters.topicId }] })
      ).map((n) => n.id);
    if (filters.tagId) {
      const tagged = (await this.byTags([filters.tagId])).map((n) => n.id);
      ids = ids ? ids.filter((x) => tagged.includes(x)) : tagged;
    }
    return rows.filter(
      (c) =>
        (!filters.nodeId || c.nodeId === filters.nodeId) &&
        (!ids || ids.includes(c.nodeId)) &&
        (!filters.decisionBy || c.decisionBy.includes(filters.decisionBy)) &&
        (!filters.from || (!!c.decisionAt && c.decisionAt.toISOString() >= filters.from)) &&
        (!filters.to ||
          (!!c.decisionAt && c.decisionAt.toISOString().slice(0, 10) <= filters.to.slice(0, 10))) &&
        (!filters.q || c.content.toLowerCase().includes(filters.q.toLowerCase())),
    );
  }
  async search(query: string): Promise<Node[]> {
    const value = query.trim().toLowerCase();
    if (!value) return [];
    return this.orm.em
      .fork()
      .find(Node, { searchText: { $like: '%' + value.replace(/[\\%_]/g, '') + '%' } });
  }
  async dashboard(userId: string) {
    const em = this.orm.em.fork();
    const nodes = await em.find(Node, {});
    const comments = await em.find(Comment, {}, { orderBy: { createdAt: 'desc' } });
    const tasks = nodes.filter((n) => n.kind === 'task');
    const reqs = nodes.filter((n) => n.kind === 'requirement');
    const open = (n: Node) => !['已完成', '已取消'].includes(n.status);
    const mine = nodes.filter(
      (n) =>
        (n.kind === 'task' && n.assigneeId === userId) ||
        (n.kind === 'requirement' && n.ownerId === userId),
    );
    const users = [
      ...new Set(nodes.flatMap((n) => [n.ownerId, n.assigneeId]).filter((v): v is string => !!v)),
    ];
    const today = now().toISOString().slice(0, 10),
      end = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
      since = new Date(Date.now() - 7 * 86400000);
    return {
      my: {
        awaitingReview: tasks.filter(
          (n) => n.reviewerId === userId && ['待验收', '验收中'].includes(n.status),
        ),
        doing: mine.filter((n) =>
          n.kind === 'task' ? ['待开始', '进行中'].includes(n.status) : open(n),
        ),
        blocked: mine.filter((n) => n.blocked && open(n)),
        comments: comments.filter(
          (c) =>
            c.mentions.includes(userId) ||
            (!!c.parentId && comments.some((p) => p.id === c.parentId && p.authorId === userId)),
        ),
      },
      team: {
        people: users.map((user) => ({
          userId: user,
          doing: nodes.filter(
            (n) => n.status === '进行中' && (n.ownerId === user || n.assigneeId === user),
          ),
          blocked: nodes.filter(
            (n) => n.blocked && open(n) && (n.ownerId === user || n.assigneeId === user),
          ).length,
        })),
        blocked: [...reqs, ...tasks].filter((n) => n.blocked && open(n)),
        upcoming: reqs.filter(
          (n) => open(n) && n.planEnd && n.planEnd >= today && n.planEnd <= end,
        ),
        progress: comments.filter(
          (c) =>
            c.createdAt >= since &&
            c.system &&
            !(c.payload as { initial?: boolean } | undefined)?.initial &&
            ['created', 'status', 'blocked', 'link'].includes(
              (c.payload as { field?: string } | undefined)?.field ?? '',
            ),
        ).slice(0, 10),
        newRequirements: reqs.filter((n) => n.createdAt >= since),
        decisions: comments.filter((c) => c.decision),
        topics: nodes
          .filter((n) => n.kind === 'topic' && !n.archived)
          .map((t) => ({
            topic: t,
            inProgress: reqs.filter((r) => r.topicId === t.id && r.status === '进行中').length,
            blocked: nodes.filter((n) => n.topicId === t.id && n.blocked && open(n)).length,
          })),
      },
    };
  }
}
