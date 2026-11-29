// 系统评论（变更记录）与最后活动时间。
// 每个写命令都在同一个事务里：改对象 → 写系统评论 → 写 outbox → 刷新最后活动时间。
import type { FieldChange, FieldValue, SystemEvent } from '../contracts/dto.ts';
import type { NodeType } from '../contracts/enums.ts';
import type { Tx } from '../db.ts';
import type { Actor } from './context.ts';

/** 收集一次更新里的字段变化；值相同的字段自动忽略。 */
export class ChangeSet {
  readonly changes: FieldChange[] = [];

  add(field: string, from: FieldValue, to: FieldValue): void {
    if (JSON.stringify(from) !== JSON.stringify(to)) this.changes.push({ field, from, to });
  }

  has(field: string): boolean {
    return this.changes.some((c) => c.field === field);
  }

  get empty(): boolean {
    return this.changes.length === 0;
  }
}

export interface RecordOptions {
  /** 系统评论正文；结论、取消原因等节点级结论写在这里并标记为决策。 */
  body?: string;
  decision?: boolean;
  /** 自动推进：操作人记为"系统"，来源沿用触发它的那次操作。 */
  automatic?: boolean;
}

/** 写一条系统评论，并在同一事务里加入通知 outbox。 */
export async function recordEvent(
  tx: Tx,
  by: Actor,
  node: { type: NodeType; id: string },
  event: SystemEvent,
  options: RecordOptions = {},
) {
  const now = new Date();
  const actor = options.automatic ? null : by;
  const comment = await tx.comment.create({
    data: {
      nodeType: node.type,
      nodeId: node.id,
      kind: 'system',
      actorId: actor?.userId ?? null,
      via: by.via,
      clientName: by.clientName,
      body: options.body ?? '',
      event: JSON.stringify(event),
      isDecision: options.decision ?? false,
      decidedAt: options.decision ? now : null,
      createdAt: now,
    },
  });
  if (options.decision && actor) {
    await tx.commentDecider.create({ data: { commentId: comment.id, userId: actor.userId } });
  }
  await tx.outbox.create({ data: { commentId: comment.id } });
  return comment;
}

/** 刷新节点及其上级的最后活动时间：任务 → 需求 → Topic。 */
export async function touch(tx: Tx, type: NodeType, id: string, at = new Date()): Promise<void> {
  const data = { lastActivityAt: at };
  if (type === 'topic') {
    await tx.topic.update({ where: { id }, data });
  } else if (type === 'idea') {
    await tx.idea.update({ where: { id }, data });
  } else if (type === 'requirement') {
    const requirement = await tx.requirement.update({ where: { id }, data });
    if (requirement.topicId) await touch(tx, 'topic', requirement.topicId, at);
  } else {
    const task = await tx.task.update({ where: { id }, data });
    if (task.requirementId) await touch(tx, 'requirement', task.requirementId, at);
    else if (task.topicId) await touch(tx, 'topic', task.topicId, at);
  }
}

/** 字段被修改：同时刷新最后修改时间、修改人和最后活动时间。 */
export function modifiedBy(actor: Actor, at = new Date()) {
  return { updatedAt: at, updatedById: actor.userId, lastActivityAt: at };
}

export function createdBy(actor: Actor) {
  return { createdById: actor.userId, createdVia: actor.via, updatedById: actor.userId };
}

export function parseEvent(raw: string | null): SystemEvent | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SystemEvent;
  } catch {
    return null;
  }
}
