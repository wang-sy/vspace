// 通知规则：只订阅一种事件——新评论（含系统评论）。规则见 spec/05-notifications.md。
import {
  buildAgentHandoffPrompt, describeEvent,
  NODE_TYPE_LABELS,
  isRestrictedClient, loadNotificationContext, parseEvent, type NotificationContext,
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

const NODE_PATHS: Record<NodeType, string> = {
  topic: 'topics',
  idea: 'ideas',
  requirement: 'requirements',
  task: 'tasks',
};

const userId = (v: FieldValue | undefined): string | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? v.id : null;
const userIds = (v: FieldValue | undefined): string[] => (Array.isArray(v) ? v.map((u) => u.id) : []);

function milestone(type: NodeType, event: SystemEvent | null): string | null {
  if (type === 'idea') return null;
  if (event?.kind === 'created') return '已创建';
  if (event?.kind !== 'changed') return null;
  for (const change of event.changes) {
    if (type === 'topic' && change.field === 'archived' && change.to === true) return '已归档';
    if (change.field !== 'status') continue;
    if (change.to === 'done') return '已完成';
    if (change.to === 'cancelled') return '已取消';
  }
  return null;
}

function excerpt(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 计算一条评论应该通知谁、发什么。每人只收一条，评论者本人不收。 */
export async function planDelivery(db: Db, comment: CommentRow, publicUrl: string, savedContext?: NotificationContext): Promise<Delivery> {
  if (comment.retracted || isRestrictedClient(comment.clientName)) return { direct: [], chats: [] };
  const event = parseEvent(comment.event);
  // 子任务已按其自身层级通知，自动推进的需求状态保留在需求时间线。
  if (event?.kind === 'changed' && event.triggeredBy) return { direct: [], chats: [] };
  const type = comment.nodeType as NodeType;
  const context = savedContext ?? await loadNotificationContext(db, type, comment.nodeId);
  if (!context) return { direct: [], chats: [] };
  const { node, parent } = context;
  const actorId = comment.authorId ?? comment.actorId;
  const actor = actorId ? await db.user.findUnique({ where: { id: actorId } }) : null;
  const who = actor?.name ?? '系统';
  const where = `${NODE_TYPE_LABELS[type]}「${node.title}」`;
  const link = { text: `打开${NODE_TYPE_LABELS[type]}`, url: `${publicUrl}/${NODE_PATHS[type]}/${encodeURIComponent(comment.nodeId)}` };
  const agentLink = { text: '复制给 Agent', url: link.url + '?handoff=agent' };
  const agentPrompt = buildAgentHandoffPrompt(type, comment.nodeId, node.title, link.url);
  const summary =
    comment.kind === 'system' && event
      ? describeEvent(event, type) + (comment.body ? `\n${comment.body}` : '')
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
    if (type === 'task') {
      for (const id of node.ownerIds) add(id, `${who} 把${where}交给了你`);
      for (const id of [...node.reviewerIds, ...node.participantIds]) add(id, `${who} 把你加入${where}`);
    }
    if (type === 'requirement') {
      for (const id of node.ownerIds) add(id, `${who} 让你负责${where}`);
      for (const id of node.participantIds) add(id, `${who} 把你加为${where}的参与人`);
    }
  }
  if (event?.kind === 'changed') {
    for (const change of event.changes) {
      if (type === 'requirement' && change.field === 'allTasksClosed' && change.to === true) {
        for (const id of node.ownerIds) add(id, `${where}的任务已全部完成`);
      }
      if (change.field === 'status' && change.to === 'to_review' && type === 'task') {
        for (const id of node.reviewerIds.length ? node.reviewerIds : (parent?.ownerIds ?? [])) add(id, `${where}等你验收`);
      }
      if (change.field === 'members') {
        const currentMembers = new Set([...node.ownerIds, ...node.reviewerIds, ...node.participantIds]);
        const before = new Set(userIds(change.from).map((id) => id.split(':')[0]));
        for (const entry of userIds(change.to)) {
          const id = entry.split(':')[0];
          if (id && currentMembers.has(id) && !before.has(id)) add(id, `${who} 把你加入${where}`);
        }
      }
      if (change.field === 'assignee' && node.ownerIds.includes(userId(change.to) ?? '')) add(userId(change.to), `${who} 把${where}交给了你`);
      if (change.field === 'participants') {
        const before = new Set(userIds(change.from));
        for (const id of userIds(change.to)) if (node.participantIds.includes(id) && !before.has(id)) add(id, `${who} 把你加为${where}的参与人`);
      }
      if (change.field === 'blocked' && change.to) {
        const title = `${where}被阻塞了`;
        for (const id of node.ownerIds) add(id, title);
        if (type === 'task') for (const id of (parent?.ownerIds ?? [])) add(id, title);
      }
    }
  }

  // 3. 回复：讨论串的顶层作者和回复过的人
  if (comment.parentId) {
    const top = await db.comment.findUnique({ where: { id: comment.parentId } });
    const replies = await db.comment.findMany({ where: { parentId: comment.parentId, retracted: false, createdAt: { lte: comment.createdAt } }, select: { authorId: true } });
    const title = `${who} 回复了${where}中的讨论`;
    if (top && !top.retracted) add(top.authorId, title);
    for (const r of replies) add(r.authorId, title);
  } else if (comment.kind === 'user') {
    // 4. 我负责或执行的节点上的新顶层评论
    for (const id of node.ownerIds) add(id, `${who} 评论了${where}`);
  }

  const keyChange = milestone(type, event);
  if (keyChange) {
    for (const audience of [node, parent]) {
      if (!audience) continue;
      for (const id of [audience.creatorId, ...audience.ownerIds, ...audience.participantIds, ...audience.reviewerIds]) {
        add(id, `${where}${keyChange}`);
      }
    }
  }

  const linkedHere = !!node.chatId && event?.kind === 'changed' &&
    event.changes.some(change => change.field === 'chatId' && change.to === node.chatId && change.from !== change.to);
  const chatIds = new Set<string>();
  if (linkedHere && node.chatId) chatIds.add(node.chatId);
  if (keyChange || (event?.kind === 'changed' && event.changes.some((change) => change.field === 'status'))) {
    if (node.chatId) chatIds.add(node.chatId);
    if (keyChange && parent?.chatId) chatIds.add(parent.chatId);
  }
  const groupMessage = linkedHere && !keyChange
    ? { title: `${where}已关联本群`, lines: [`此群将接收这项${NODE_TYPE_LABELS[type]}的进展通知。`], link, agentLink, agentPrompt }
    : { title: `${where}${keyChange ?? '状态更新'}`, lines: [`${who}：${lines[0]}`], link, agentLink, agentPrompt };
  const recipients = reasons.size
    ? await db.user.findMany({ where: { id: { in: [...reasons.keys()] }, notifyEnabled: true }, select: { id: true } })
    : [];
  return {
    direct: recipients.map((u) => ({ userId: u.id, message: { title: reasons.get(u.id)!, lines, link, agentLink, agentPrompt } })),
    chats: [...chatIds].map((chatId) => ({ chatId, message: groupMessage })),
  };
}
