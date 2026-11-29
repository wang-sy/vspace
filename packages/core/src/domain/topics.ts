import type { Prisma } from '@prisma/client';
import type { Topic } from '../contracts/dto.ts';
import type { CreateTopicInput, UpdateTopicInput } from '../contracts/inputs.ts';
import type { Ctx } from './context.ts';
import { notFound } from './errors.ts';
import { ChangeSet, createdBy, modifiedBy, recordEvent } from './journal.ts';
import { namedUser, resolveOptionalUser } from './refs.ts';
import { toTopics } from './views.ts';

export async function listTopics(ctx: Ctx, input: { includeArchived?: boolean } = {}) {
  const rows = await ctx.db.topic.findMany({
    where: input.includeArchived ? {} : { archived: false },
    orderBy: [{ archived: 'asc' }, { createdAt: 'asc' }],
  });
  return toTopics(ctx.db, rows);
}

export async function getTopic(ctx: Ctx, id: string): Promise<Topic> {
  const row = await ctx.db.topic.findUnique({ where: { id } });
  if (!row) throw notFound('Topic');
  const [topic] = await toTopics(ctx.db, [row]);
  if (!topic) throw notFound('Topic');
  return topic;
}

export async function createTopic(ctx: Ctx, input: CreateTopicInput): Promise<Topic> {
  const id = await ctx.db.$transaction(async (tx) => {
    const owner = await resolveOptionalUser(tx, input.ownerId);
    const topic = await tx.topic.create({
      data: {
        name: input.name,
        description: input.description ?? '',
        ownerId: owner?.id ?? null,
        chatId: input.chatId ?? null,
        ...createdBy(ctx.actor),
      },
    });
    await recordEvent(tx, ctx.actor, { type: 'topic', id: topic.id }, { kind: 'created' });
    return topic.id;
  });
  return getTopic(ctx, id);
}

export async function updateTopic(ctx: Ctx, input: UpdateTopicInput): Promise<Topic> {
  await ctx.db.$transaction(async (tx) => {
    const current = await tx.topic.findUnique({ where: { id: input.id } });
    if (!current) throw notFound('Topic');
    const changes = new ChangeSet();
    const data: Prisma.TopicUncheckedUpdateInput = {};

    if (input.name !== undefined) {
      changes.add('name', current.name, input.name);
      data.name = input.name;
    }
    if (input.description !== undefined) {
      changes.add('description', current.description, input.description);
      data.description = input.description;
    }
    if (input.ownerId !== undefined) {
      const owner = await resolveOptionalUser(tx, input.ownerId);
      changes.add('owner', await namedUser(tx, current.ownerId), owner);
      data.ownerId = owner?.id ?? null;
    }
    if (input.chatId !== undefined) {
      changes.add('chatId', current.chatId, input.chatId);
      data.chatId = input.chatId;
    }
    if (input.archived !== undefined) {
      changes.add('archived', current.archived, input.archived);
      data.archived = input.archived;
    }
    if (changes.empty) return;
    await tx.topic.update({ where: { id: current.id }, data: { ...data, ...modifiedBy(ctx.actor) } });
    await recordEvent(tx, ctx.actor, { type: 'topic', id: current.id }, {
      kind: 'changed',
      changes: changes.changes,
    });
  });
  return getTopic(ctx, input.id);
}
