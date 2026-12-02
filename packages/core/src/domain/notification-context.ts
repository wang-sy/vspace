import type { NodeType } from '../contracts/enums.ts';
import type { Tx } from '../db.ts';

interface NodeInfo {
  nodeType: NodeType;
  id: string;
  title: string;
  creatorId: string;
  /** 负责人：需求负责人、任务执行人、Topic 负责人、想法提出人。 */
  ownerIds: string[];
  participantIds: string[];
  reviewerIds: string[];
  chatId: string | null;
}

export interface NotificationContext {
  node: NodeInfo;
  parent: NodeInfo | null;
}

function memberAudience(
  nodeType: 'task' | 'requirement',
  row: { id: string; title: string; createdById: string; chatId: string | null },
  members: { duty: string; userId: string }[],
): NodeInfo {
  return {
    nodeType, id: row.id,
    title: row.title,
    creatorId: row.createdById,
    ownerIds: members.filter((m) => m.duty === 'owner').map((m) => m.userId),
    participantIds: members.filter((m) => m.duty === 'member').map((m) => m.userId),
    reviewerIds: members.filter((m) => m.duty === 'reviewer').map((m) => m.userId),
    chatId: row.chatId,
  };
}

async function loadTopic(db: Tx, id: string): Promise<NodeInfo | null> {
  const topic = await db.topic.findUnique({ where: { id } });
  return topic && {
    nodeType: 'topic', id,
    title: topic.name,
    creatorId: topic.createdById,
    ownerIds: topic.ownerId ? [topic.ownerId] : [],
    participantIds: [],
    reviewerIds: [],
    chatId: topic.chatId,
  };
}

async function loadRequirement(db: Tx, id: string) {
  const [row, members] = await Promise.all([
    db.requirement.findUnique({ where: { id } }),
    db.member.findMany({ where: { nodeType: 'requirement', nodeId: id } }),
  ]);
  return row && { audience: memberAudience('requirement', row, members), topicId: row.topicId };
}

export async function loadNotificationContext(db: Tx, type: NodeType, id: string): Promise<NotificationContext | null> {
  if (type === 'task') {
    const [row, members] = await Promise.all([
      db.task.findUnique({ where: { id } }),
      db.member.findMany({ where: { nodeType: 'task', nodeId: id } }),
    ]);
    if (!row) return null;
    let parent = null;
    if (row.requirementId) parent = (await loadRequirement(db, row.requirementId))?.audience ?? null;
    else if (row.topicId) parent = await loadTopic(db, row.topicId);
    return { node: memberAudience('task', row, members), parent };
  }
  if (type === 'requirement') {
    const requirement = await loadRequirement(db, id);
    if (!requirement) return null;
    const parent = requirement.topicId ? await loadTopic(db, requirement.topicId) : null;
    return { node: requirement.audience, parent };
  }
  if (type === 'topic') {
    const node = await loadTopic(db, id);
    return node && { node, parent: null };
  }
  const idea = await db.idea.findUnique({ where: { id } });
  return idea && {
    node: {
      nodeType: 'idea', id,
      title: idea.title,
      creatorId: idea.createdById,
      ownerIds: [idea.proposerId],
      participantIds: [],
      reviewerIds: [],
      chatId: null,
    },
    parent: null,
  };
}

// Only local routing data is captured here. Delivery is asynchronous.
export async function queueNotification(
  tx: Tx, comment: { id: string; nodeType: string; nodeId: string }, skipped: boolean,
) {
  const audience = skipped ? null : await loadNotificationContext(tx, comment.nodeType as NodeType, comment.nodeId);
  await tx.outbox.create({ data: {
    commentId: comment.id, status: skipped ? 'skipped' : 'pending', audience: audience ? JSON.stringify(audience) : null,
  } });
}
