import { recordedWrite } from './recorded-write.ts';
import { replaceMembers } from './members.ts';
import type { Prisma } from '@prisma/client';
import type { IdeaDetail, IdeaSummary, NodeRef } from '../contracts/dto.ts';
import { IDEA_CLOSED, type Via } from '../contracts/enums.ts';
import type {
  ConvertIdeaInput,
  CreateIdeaInput,
  ListIdeasInput,
  UpdateIdeaInput,
} from '../contracts/inputs.ts';
import type { Ctx } from './context.ts';
import { invalid, notFound } from './errors.ts';
import { ChangeSet, createdBy, modifiedBy, recordEvent, touch } from './journal.ts';
import { linkedNodes } from './links.ts';
import {
  findNodeRefs,
  replaceTags,
  resolveOptionalTopic,
  resolveTagsForFilter,
  resolveTagsForWrite,
  resolveUser,
} from './refs.ts';
import { tagFilterIds } from './tags.ts';
import { iso, loadUsers, toIdeaSummaries } from './views.ts';

export async function listIdeas(ctx: Ctx, input: ListIdeasInput = {}): Promise<IdeaSummary[]> {
  const where: Prisma.IdeaWhereInput = {};
  if (input.status?.length) where.status = { in: input.status };
  else if (!input.includeClosed) where.status = { notIn: [...IDEA_CLOSED] };
  if (input.proposerId) where.proposerId = (await resolveUser(ctx.db, input.proposerId)).id;
  if (input.tags?.length) {
    const tagIds = await resolveTagsForFilter(ctx.db, input.tags);
    where.id = { in: tagIds ? await tagFilterIds(ctx.db, 'idea', tagIds) : [] };
  }
  const rows = await ctx.db.idea.findMany({
    where,
    orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
    skip: input.offset ?? 0,
    take: input.limit ?? 200,
  });
  return toIdeaSummaries(ctx.db, rows);
}

export async function getIdea(ctx: Ctx, id: string): Promise<IdeaDetail> {
  const row = await ctx.db.idea.findUnique({ where: { id } });
  if (!row) throw notFound('想法');
  const [summary] = await toIdeaSummaries(ctx.db, [row]);
  if (!summary) throw notFound('想法');
  const [sources, links, user] = await Promise.all([
    ctx.db.requirementSourceIdea.findMany({ where: { ideaId: id } }),
    linkedNodes(ctx.db, { type: 'idea', id }),
    loadUsers(ctx.db, [row.createdById]),
  ]);
  const refs = await findNodeRefs(
    ctx.db,
    sources.map((s) => ({ type: 'requirement', id: s.requirementId })),
  );
  return {
    ...summary,
    description: row.description,
    conclusion: row.conclusion,
    requirements: sources.flatMap((s) => refs.get(`requirement:${s.requirementId}`) ?? []),
    links,
    createdBy: user(row.createdById),
    createdVia: row.createdVia as Via,
    updatedAt: iso(row.updatedAt),
  };
}

export async function createIdea(ctx: Ctx, input: CreateIdeaInput): Promise<IdeaDetail> {
  const id = await recordedWrite(ctx, async (tx) => {
    const idea = await tx.idea.create({
      data: {
        title: input.title,
        description: input.description ?? '',
        proposerId: ctx.actor.userId,
        status: 'open',
        ...createdBy(ctx.actor),
      },
    });
    if (input.tags?.length) {
      await replaceTags(tx, 'idea', idea.id, await resolveTagsForWrite(tx, ctx.actor, input.tags));
    }
    await recordEvent(tx, ctx.actor, { type: 'idea', id: idea.id }, { kind: 'created' });
    return idea.id;
  });
  return getIdea(ctx, id);
}

export async function updateIdea(ctx: Ctx, input: UpdateIdeaInput): Promise<IdeaDetail> {
  await ctx.db.$transaction(async (tx) => {
    const current = await tx.idea.findUnique({ where: { id: input.id } });
    if (!current) throw notFound('想法');
    const changes = new ChangeSet();
    const data: Prisma.IdeaUncheckedUpdateInput = {};

    if (input.title !== undefined) {
      changes.add('title', current.title, input.title);
      data.title = input.title;
    }
    if (input.description !== undefined) {
      changes.add('description', current.description, input.description);
      data.description = input.description;
    }
    if (input.tags !== undefined) {
      const diff = await replaceTags(
        tx,
        'idea',
        current.id,
        await resolveTagsForWrite(tx, ctx.actor, input.tags),
      );
      if (diff) changes.add('tags', diff.from, diff.to);
    }
    const conclusion = input.conclusion?.trim();
    if (input.conclusion !== undefined) {
      changes.add('conclusion', current.conclusion, input.conclusion);
      data.conclusion = input.conclusion;
    }
    if (input.status !== undefined && input.status !== current.status) {
      const needsConclusion = input.status === 'concluded' || input.status === 'closed';
      if (needsConclusion && !(conclusion ?? current.conclusion.trim())) {
        throw invalid(input.status === 'closed' ? '关闭想法需要写明为什么不做' : '请先写下结论');
      }
      changes.add('status', current.status, input.status);
      data.status = input.status;
    }
    if (changes.empty) return;

    await tx.idea.update({ where: { id: current.id }, data: { ...data, ...modifiedBy(ctx.actor) } });
    // 写下结论时，把结论正文写进这条系统评论，讨论里直接能看到。
    const withBody = changes.has('conclusion') && Boolean(conclusion);
    await recordEvent(
      tx,
      ctx.actor,
      { type: 'idea', id: current.id },
      { kind: 'changed', changes: changes.changes },
      withBody ? { body: conclusion } : {},
    );
  });
  return getIdea(ctx, input.id);
}

/** 想法转需求：生成一个或多个需求，记录来源，想法状态改为已转需求。 */
export async function convertIdea(ctx: Ctx, input: ConvertIdeaInput): Promise<IdeaDetail> {
  const id = await recordedWrite(ctx, async (tx) => {
    const idea = await tx.idea.findUnique({ where: { id: input.id } });
    if (!idea) throw notFound('想法');
    const created: NodeRef[] = [];
    const ideaRef: NodeRef = { type: 'idea', id: idea.id, title: idea.title, status: 'converted' };
    for (const item of input.requirements) {
      const topic = await resolveOptionalTopic(tx, item.topicId);
      const requirement = await tx.requirement.create({
        data: {
          title: item.title,
          description: item.description ?? '',
          topicId: topic?.id ?? null,
          type: item.type ?? 'product',
          priority: item.priority ?? 'P2',
          status: 'backlog',
          ...createdBy(ctx.actor),
        },
      });
      await replaceMembers(tx, 'requirement', requirement.id, item.ownerId ? [{ user: item.ownerId, duty: 'owner' }] : []);
      await tx.requirementSourceIdea.create({
        data: { requirementId: requirement.id, ideaId: idea.id },
      });
      await recordEvent(tx, ctx.actor, { type: 'requirement', id: requirement.id }, {
        kind: 'created',
        from: ideaRef,
      });
      if (topic) await touch(tx, 'topic', topic.id, undefined, ctx.actor);
      created.push({ type: 'requirement', id: requirement.id, title: requirement.title, status: 'backlog' });
    }
    if (idea.status !== 'converted') {
      await tx.idea.update({
        where: { id: idea.id },
        data: { status: 'converted', ...modifiedBy(ctx.actor) },
      });
    } else {
      await touch(tx, 'idea', idea.id, undefined, ctx.actor);
    }
    await recordEvent(tx, ctx.actor, { type: 'idea', id: idea.id }, {
      kind: 'converted',
      requirements: created,
    });
    return idea.id;
  });
  return getIdea(ctx, id);
}
