// 通知规则：只订阅一种事件——新评论（含系统评论）。规则见 spec/05-notifications.md。
import {
  describeEvent,
  NODE_TYPE_LABELS,
  parseEvent,
  type Db,
  type FieldValue,
  type NodeType,
  type SystemEvent,
} from '@vspace/core';
import type { ImMessage } from '../im/adapter.ts';

export type CommentRow = Awaited<ReturnType<Db['comment']['findUniqueOrThrow']>>;

export interface Delivery {
  /** 私聊的接收人（用户 ID）及各自的消息。 */
  direct: { userId: string; message: ImMessage }[];
  /** 发到群里的消息。 */
  chats: { chatId: string; message: ImMessage }[];
}

interface NodeInfo {
  type: NodeType;
  id: string;
  title: string;
  /** 负责人：需求负责人、任务执行人、Topic 负责人、想法提出人。 */
  ownerId: string | null;
  participantIds: string[];
  reviewerId: string | null;
  /** 任务所属需求的负责人；没有需求时是 Topic 负责人。 */
  upstreamOwnerId: string | null;
  chatId: string | null;
}

const NODE_PATHS: Record<NodeType, string> = {
  topic: 'topics',
  idea: 'ideas',
  requirement: 'requirements',
  task: 'tasks',
};

async function loadNode(db: Db, type: NodeType, id: string): Promise<NodeInfo | null> {
  if (type === 'requirement') {
    const r = await db.requirement.findUnique({ where: { id } });
    if (!r) return null;
    const participants = await db.requirementParticipant.findMany({ where: { requirementId: id } });
    const topic = r.topicId ? await db.topic.findUnique({ where: { id: r.topicId } }) : null;
    return {
      type,
      id,
      title: r.title,
      ownerId: r.ownerId,
      participantIds: participants.map((p) => p.userId),
      reviewerId: null,
      upstreamOwnerId: null,
      chatId: r.chatId ?? topic?.chatId ?? null,
    };
  }
  if (type === 'task') {
    const t = await db.task.findUnique({ where: { id } });
    if (!t) return null;
    const req = t.requirementId ? await db.requirement.findUnique({ where: { id: t.requirementId } }) : null;
    const topicId = req ? req.topicId : t.topicId;
    const topic = topicId ? await db.topic.findUnique({ where: { id: topicId } }) : null;
    return {
      type,
      id,
      title: t.title,
      ownerId: t.assigneeId,
      participantIds: [],
      reviewerId: t.reviewerId,
      upstreamOwnerId: req ? req.ownerId : (topic?.ownerId ?? null),
      chatId: req?.chatId ?? topic?.chatId ?? null,
    };
  }
  if (type === 'topic') {
    const t = await db.topic.findUnique({ where: { id } });
    if (!t) return null;
    return {
      type,
      id,
      title: t.name,
      ownerId: t.ownerId,
      participantIds: [],
      reviewerId: null,
      upstreamOwnerId: null,
      chatId: t.chatId,
    };
  }
  const idea = await db.idea.findUnique({ where: { id } });
  if (!idea) return null;
  return {
    type,
    id,
    title: idea.title,
    ownerId: idea.proposerId,
    participantIds: [],
    reviewerId: null,
    upstreamOwnerId: null,
    chatId: null,
  };
}

const userId = (v: FieldValue | undefined): string | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? v.id : null;
const userIds = (v: FieldValue | undefined): string[] => (Array.isArray(v) ? v.map((u) => u.id) : []);

function excerpt(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 计算一条评论应该通知谁、发什么。每人只收一条，评论者本人不收。 */
export async function planDelivery(db: Db, comment: CommentRow, publicUrl: string): Promise<Delivery> {
  const node = await loadNode(db, comment.nodeType as NodeType, comment.nodeId);
  if (!node) return { direct: [], chats: [] };
  const actorId = comment.authorId ?? comment.actorId;
  const actor = actorId ? await db.user.findUnique({ where: { id: actorId } }) : null;
  const who = actor?.name ?? '系统';
  const where = `${NODE_TYPE_LABELS[node.type]}「${node.title}」`;
  const link = { text: `打开${NODE_TYPE_LABELS[node.type]}`, url: `${publicUrl}/${NODE_PATHS[node.type]}/${node.id}` };
  const event: SystemEvent | null = parseEvent(comment.event);
  const summary =
    comment.kind === 'system' && event
      ? describeEvent(event, node.type) + (comment.body ? `\n${comment.body}` : '')
      : comment.body;
  const lines = [excerpt(summary, 300)];

  const reasons = new Map<string, string>();
  const add = (id: string | null | undefined, title: string) => {
    if (id && id !== actorId && !reasons.has(id)) reasons.set(id, title);
  };

  // 1. @ 提到
  const mentions = await db.commentMention.findMany({ where: { commentId: comment.id } });
  for (const m of mentions) add(m.userId, `${who} 在${where}中提到了你`);

  // 2. 系统事件。新建时直接指定的执行人、负责人、参与人，等同于一次指派。
  if (event?.kind === 'created') {
    if (node.type === 'task') add(node.ownerId, `${who} 把${where}交给了你`);
    if (node.type === 'requirement') {
      add(node.ownerId, `${who} 让你负责${where}`);
      for (const id of node.participantIds) add(id, `${who} 把你加为${where}的参与人`);
    }
  }
  if (event?.kind === 'changed') {
    for (const change of event.changes) {
      if (change.field === 'status' && change.to === 'to_review' && node.type === 'task') {
        add(node.reviewerId ?? node.upstreamOwnerId, `${where}等你验收`);
      }
      if (change.field === 'assignee') add(userId(change.to), `${who} 把${where}交给了你`);
      if (change.field === 'participants') {
        const before = new Set(userIds(change.from));
        for (const id of userIds(change.to)) if (!before.has(id)) add(id, `${who} 把你加为${where}的参与人`);
      }
      if (change.field === 'blocked' && change.to) {
        const title = `${where}被阻塞了`;
        add(node.ownerId, title);
        if (node.type === 'task') add(node.upstreamOwnerId, title);
      }
    }
  }

  // 3. 回复：讨论串的顶层作者和回复过的人
  if (comment.parentId) {
    const top = await db.comment.findUnique({ where: { id: comment.parentId } });
    const replies = await db.comment.findMany({ where: { parentId: comment.parentId }, select: { authorId: true } });
    const title = `${who} 回复了${where}中的讨论`;
    add(top?.authorId, title);
    for (const r of replies) add(r.authorId, title);
  } else if (comment.kind === 'user') {
    // 4. 我负责或执行的节点上的新顶层评论
    add(node.ownerId, `${who} 评论了${where}`);
  }

  // 5. 新决策
  const chats: Delivery['chats'] = [];
  if (comment.isDecision) {
    const title = `${where}有新决策`;
    add(node.ownerId, title);
    for (const id of node.participantIds) add(id, title);
    if (node.chatId) chats.push({ chatId: node.chatId, message: { title, lines, link } });
  } else if (node.chatId && event?.kind === 'changed' && event.changes.some((c) => c.field === 'status')) {
    // 节点绑定了群：状态变化同步到群里。
    chats.push({ chatId: node.chatId, message: { title: `${where}状态更新`, lines: [`${who}：${lines[0]}`], link } });
  }

  const recipients = reasons.size
    ? await db.user.findMany({ where: { id: { in: [...reasons.keys()] }, notifyEnabled: true }, select: { id: true } })
    : [];
  return {
    direct: recipients.map((u) => ({ userId: u.id, message: { title: reasons.get(u.id)!, lines, link } })),
    chats,
  };
}
