import { queueNotification } from './notification-context.ts';
// 系统评论（变更记录）与最后活动时间。
// 每个写命令都在同一个事务里：改对象 → 写系统评论 → 写 outbox → 刷新最后活动时间。
import type { FieldChange, FieldValue, SystemEvent } from '../contracts/dto.ts';
import type { NodeType } from '../contracts/enums.ts';
import type { Tx } from '../db.ts';
import { storedClientName, type Actor } from './context.ts';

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
  /** 系统评论正文；想法结论、取消原因等写在这里。 */
  body?: string;
  /** 自动推进：操作人记为"系统"，来源沿用触发它的那次操作。 */
  automatic?: boolean;
  skipNotification?: boolean;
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
  if (event.kind === 'changed' && event.changes.some(change => change.field === 'chatId')) {
    await tx.nodeChatInvitation.deleteMany({ where: { nodeType: node.type, nodeId: node.id } });
  }
  const actor = options.automatic ? null : by;
  const comment = await tx.comment.create({
    data: {
      nodeType: node.type,
      nodeId: node.id,
      kind: 'system',
      actorId: actor?.userId ?? null,
      via: by.via,
      clientName: storedClientName(by),
      body: options.body ?? '',
      event: JSON.stringify(event),
      createdAt: now,
    },
  });
  if (node.type === 'requirement' && event.kind === 'changed') {
    const change = event.changes.find(c => c.field === 'status');
    if (change && typeof change.to === 'string') {
      const tables = process.env.DB_PROVIDER === 'postgresql'
        ? await tx.$queryRawUnsafe<{name: string}[]>("SELECT table_name AS name FROM information_schema.tables WHERE table_name = 'requirement_status_history'")
        : await tx.$queryRawUnsafe<{name: string}[]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'requirement_status_history'");
      if (tables.length && (by.via === 'web' || isImportActor(by))) {
        const kind = isImportActor(by) ? 'import' : 'manual';
        await tx.$executeRaw`INSERT INTO requirement_status_history (req_id,status,at,source_key,actor_kind,note) VALUES (${node.id},${change.to},${now},${comment.id},${kind},${options.body ?? null})`;
      }
    }
  }
  await queueNotification(tx, comment, isImportActor(by) || options.skipNotification === true || process.env.NOTIFICATIONS_ENABLED === 'false');
  return comment;
}

/** 刷新节点及其上级的最后活动时间：任务 → 需求 → Topic。 */
export const isImportActor = (actor: Actor) => actor.historicalImport === true;

export async function touch(tx: Tx, type: NodeType, id: string, at = new Date(), actor?: Actor): Promise<void> {
  if (actor && isImportActor(actor)) return;
  const data = { lastActivityAt: at };
  if (type === 'topic') {
    await tx.topic.update({ where: { id }, data });
  } else if (type === 'idea') {
    await tx.idea.update({ where: { id }, data });
  } else if (type === 'requirement') {
    const requirement = await tx.requirement.update({ where: { id }, data });
    if (actor?.via === 'web') {
      const columns = process.env.DB_PROVIDER === 'postgresql'
        ? await tx.$queryRawUnsafe<{name: string}[]>(`SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'Requirement'`)
        : await tx.$queryRawUnsafe<{name: string}[]>('PRAGMA table_info("Requirement")');
      if (['business_activity_at', 'last_evidenced_at'].every(name => columns.some(c => c.name === name))) {
        const tables = process.env.DB_PROVIDER === 'postgresql'
          ? await tx.$queryRawUnsafe<{name: string}[]>("SELECT table_name AS name FROM information_schema.tables WHERE table_name = 'requirement_activity_evidence'")
          : await tx.$queryRawUnsafe<{name: string}[]>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'requirement_activity_evidence'");
        const rows = tables.length ? await tx.$queryRaw<{event_at: Date | string}[]>`SELECT event_at FROM requirement_activity_evidence WHERE req_id = ${id}` : [];
        const latestMs = Math.max(at.getTime(), ...rows.map(r => new Date(r.event_at).getTime()).filter(Number.isFinite));
        const latest = new Date(latestMs);
        await tx.$executeRaw`UPDATE "Requirement" SET business_activity_at = ${latest} WHERE id = ${id}`;
      }
    }
    if (requirement.topicId) await touch(tx, 'topic', requirement.topicId, at, actor);
  } else {
    const task = await tx.task.update({ where: { id }, data });
    if (task.requirementId) await touch(tx, 'requirement', task.requirementId, at, actor);
    else if (task.topicId) await touch(tx, 'topic', task.topicId, at, actor);
  }
}

/** 字段被修改：同时刷新最后修改时间、修改人和最后活动时间。 */
export function modifiedBy(actor: Actor, at = new Date()) {
  return isImportActor(actor) ? {} : { updatedAt: at, updatedById: actor.userId, lastActivityAt: at };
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
