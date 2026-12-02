import { recordedWrite } from './recorded-write.ts';
import { queueNotification } from './notification-context.ts';
import type { Comment as CommentRow } from '@prisma/client';
import type { Comment, CommentVersion } from '../contracts/dto.ts';
import type { NodeType } from '../contracts/enums.ts';
import type {
  AddCommentInput,
  EditCommentInput,
  ListCommentsInput,
  NodeRefInput,
  SearchInput,
} from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import { isRestrictedClient, storedClientName, type Ctx } from './context.ts';
import { forbidden, invalid, notFound } from './errors.ts';
import { isImportActor, touch } from './journal.ts';
import { getNodeRef, resolveUser } from './refs.ts';
import { iso, toComments } from './views.ts';

/** 找出正文里 @名字 提到的用户。 */
async function mentionedUsers(tx: Tx, body: string, explicit: string[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const ref of explicit) ids.add((await resolveUser(tx, ref)).id);
  if (body.includes('@')) {
    const users = await tx.user.findMany({ select: { id: true, name: true } });
    for (const u of users) if (body.includes(`@${u.name}`)) ids.add(u.id);
  }
  return [...ids];
}

async function viewComment(ctx: Ctx, id: string): Promise<Comment> {
  const row = await ctx.db.comment.findUnique({ where: { id } });
  if (!row) throw notFound('评论');
  const [view] = await toComments(ctx.db, [row]);
  if (!view) throw notFound('评论');
  return view;
}

export async function addComment(ctx: Ctx, input: AddCommentInput): Promise<Comment> {
  const id = await recordedWrite(ctx, async (tx) => {
    const node = await getNodeRef(tx, input.node);
    let parentId: string | null = null;
    if (input.parentId) {
      const parent = await tx.comment.findUnique({ where: { id: input.parentId } });
      if (!parent || parent.nodeType !== node.type || parent.nodeId !== node.id) {
        throw invalid('回复的评论不在这个节点上');
      }
      // 只有一层讨论串：回复一条回复时，挂到同一条顶层评论下。
      parentId = parent.parentId ?? parent.id;
    }
    const now = new Date();
    const comment = await tx.comment.create({
      data: {
        nodeType: node.type,
        nodeId: node.id,
        parentId,
        kind: 'user',
        authorId: ctx.actor.userId,
        via: ctx.actor.via,
        clientName: storedClientName(ctx.actor),
        body: input.body,
        links: JSON.stringify(input.links ?? []),
        createdAt: now,
      },
    });
    const mentions = await mentionedUsers(tx, input.body, input.mentionIds ?? []);
    if (mentions.length) {
      await tx.commentMention.createMany({
        data: mentions.map((userId) => ({ commentId: comment.id, userId })),
      });
    }
    await queueNotification(tx, comment, isImportActor(ctx.actor) || process.env.NOTIFICATIONS_ENABLED === 'false');
    await touch(tx, node.type, node.id, now, ctx.actor);
    return comment.id;
  });
  return viewComment(ctx, id);
}

async function ownComment(tx: Tx, ctx: Ctx, id: string): Promise<CommentRow> {
  const comment = await tx.comment.findUnique({ where: { id } });
  if (!comment) throw notFound('评论');
  if (comment.kind === 'system') throw forbidden('系统评论不能编辑或撤回');
  if (comment.authorId !== ctx.actor.userId) throw forbidden('只能编辑或撤回自己的评论');
  if (comment.retracted) throw invalid('评论已撤回');
  return comment;
}

export async function editComment(ctx: Ctx, input: EditCommentInput): Promise<Comment> {
  await ctx.db.$transaction(async (tx) => {
    const comment = await ownComment(tx, ctx, input.id);
    await tx.commentVersion.create({
      data: { commentId: comment.id, body: comment.body, links: comment.links },
    });
    await tx.comment.update({
      where: { id: comment.id },
      data: {
        body: input.body,
        links: input.links ? JSON.stringify(input.links) : comment.links,
        editedAt: new Date(),
      },
    });
    await touch(tx, comment.nodeType as NodeType, comment.nodeId, new Date(), ctx.actor);
  });
  return viewComment(ctx, input.id);
}

export async function retractComment(ctx: Ctx, id: string): Promise<Comment> {
  await ctx.db.$transaction(async (tx) => {
    const comment = await ownComment(tx, ctx, id);
    await tx.commentVersion.create({
      data: { commentId: comment.id, body: comment.body, links: comment.links },
    });
    await tx.comment.update({ where: { id }, data: { retracted: true } });
  });
  return viewComment(ctx, id);
}

export async function commentVersions(ctx: Ctx, id: string): Promise<CommentVersion[]> {
  const comment = await ctx.db.comment.findUnique({ where: { id }, select: { clientName: true } });
  if (!comment) throw notFound('评论');
  if (isRestrictedClient(comment.clientName)) throw forbidden('来源受限');
  const rows = await ctx.db.commentVersion.findMany({
    where: { commentId: id },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map((r) => ({
    body: r.body,
    links: JSON.parse(r.links) as string[],
    createdAt: iso(r.createdAt),
  }));
}

/** 按可见的用户评论分页。受限原文和撤回记录均不能影响结果或占据分页位置。 */
export async function searchCommentBodies(ctx: Ctx, input: SearchInput): Promise<Comment[]> {
  // Classify the stored client labels with the same rule as the comment view, before applying offset.
  const clients = await ctx.db.comment.findMany({
    where: { kind: 'user', clientName: { not: null } }, distinct: ['clientName'], select: { clientName: true },
  });
  const visible = clients.flatMap(({ clientName }) => clientName && !isRestrictedClient(clientName) ? [clientName] : []);
  const rows = await ctx.db.comment.findMany({
    where: { kind: 'user', retracted: false, body: { contains: input.query },
      OR: [{ clientName: null }, { clientName: { in: visible } }] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: input.offset ?? 0, take: input.limit ?? 20,
  });
  return toComments(ctx.db, rows);
}

export async function resolveComment(ctx: Ctx, id: string, resolved: boolean): Promise<Comment> {
  const comment = await ctx.db.comment.findUnique({ where: { id } });
  if (!comment) throw notFound('评论');
  if (comment.parentId) throw invalid('只有顶层评论可以标记为已解决');
  await ctx.db.comment.update({ where: { id }, data: { resolved } });
  return viewComment(ctx, id);
}

/** 节点评论流的范围：需求包含其下所有任务的评论；其他节点只看自己的。 */
async function streamScope(tx: Tx, node: NodeRefInput) {
  if (node.type !== 'requirement') return [{ nodeType: node.type, nodeId: node.id }];
  const tasks = await tx.task.findMany({ where: { requirementId: node.id }, select: { id: true } });
  return [
    { nodeType: 'requirement' as NodeType, nodeId: node.id },
    ...(tasks.length ? [{ nodeType: 'task' as NodeType, nodeId: { in: tasks.map((t) => t.id) } }] : []),
  ];
}

/** 读取节点的评论流（回复折叠到顶层评论下），并记下本次查看时间。 */
export async function listComments(ctx: Ctx, input: ListCommentsInput): Promise<Comment[]> {
  await getNodeRef(ctx.db, input.node);
  const scope = await streamScope(ctx.db, input.node);
  const rows = await ctx.db.comment.findMany({
    where: { OR: scope },
    orderBy: { createdAt: 'asc' },
  });
  const key = {
    userId: ctx.actor.userId,
    nodeType: input.node.type,
    nodeId: input.node.id,
  };
  const view = await ctx.db.nodeView.findUnique({ where: { userId_nodeType_nodeId: key } });
  const comments = await toComments(ctx.db, rows, {
    threaded: true,
    viewerId: ctx.actor.userId,
    lastViewedAt: view?.viewedAt ?? null,
  });
  if (input.markRead !== false) await ctx.db.nodeView.upsert({
    where: { userId_nodeType_nodeId: key },
    create: { ...key, viewedAt: new Date() },
    update: { viewedAt: new Date() },
  });
  return comments;
}

export async function getCommentThread(ctx: Ctx, id: string): Promise<Comment> {
  const comment = await ctx.db.comment.findUnique({ where: { id } });
  if (!comment) throw notFound('评论');
  const rootId = comment.parentId ?? comment.id;
  const rows = await ctx.db.comment.findMany({
    where: { OR: [{ id: rootId }, { parentId: rootId }] },
    orderBy: { createdAt: 'asc' },
  });
  const [root] = await toComments(ctx.db, rows, { threaded: true });
  if (!root) throw notFound('评论');
  return root;
}
