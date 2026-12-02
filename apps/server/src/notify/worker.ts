// Each recipient has a durable receipt. No transaction holds a database lock during a network call.
import { randomUUID } from 'node:crypto';
import { loadNotificationContext, parseEvent, type Db, type NodeType, type NotificationContext } from '@vspace/core';
import type { Deps } from '../http.ts';
import type { ImMessage } from '../im/adapter.ts';
import { retryNodeInvitations } from '../im/node-chat-invitations.ts';
import { resolveFeishuRecipients } from '../im/recipients.ts';
import { planDelivery, type CommentRow } from './rules.ts';

const MAX_ATTEMPTS = 5;
const BATCH = 20;
const LEASE_MS = 60_000;
const IDENTITY_RETRY_MS = 15 * 60_000;
// Feishu guarantees deduplication for one hour. Leave time for the last request to complete.
const SAFE_RETRY_WINDOW_MS = 55 * 60_000;
type Receipt = Awaited<ReturnType<Db['notificationDelivery']['findUniqueOrThrow']>> & { outbox: { commentId: string } };

function retry(attempts: number, error: unknown) {
  return {
    attempts,
    status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
    lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    nextAttemptAt: new Date(Date.now() + 2 ** attempts * 30_000),
  };
}

async function originalPlan(deps: Deps, comment: CommentRow, saved: string | null) {
  if (saved) return planDelivery(deps.db, comment, deps.config.publicUrl, JSON.parse(saved) as NotificationContext);
  // Legacy events have no routing snapshot. Do not backfill a changed channel with today's audience.
  const context = await loadNotificationContext(deps.db, comment.nodeType as NodeType, comment.nodeId);
  if (!context) return { direct: [], chats: [] };
  const plan = await planDelivery(deps.db, comment, deps.config.publicUrl, context);
  const nodes = context.parent ? [context.node, context.parent] : [context.node];
  const later = await deps.db.comment.findMany({
    where: { id: { not: comment.id }, kind: 'system', createdAt: { gte: comment.createdAt },
      OR: nodes.map(n => ({ nodeType: n.nodeType, nodeId: n.id })) }, select: { event: true },
  });
  const changed = new Set(later.flatMap(c => {
    const event = parseEvent(c.event);
    return event?.kind === 'changed' ? event.changes.map(change => change.field) : [];
  }));
  const moved = changed.has('topic') || changed.has('requirement');
  if (moved || changed.has('chatId')) plan.chats = [];
  if (moved || ['members', 'participants', 'owner', 'assignee', 'reviewer'].some(key => changed.has(key))) plan.direct = [];
  return plan;
}

/** Materialize receipts once from the audience that existed at the time of the event. */
async function planEvents(deps: Deps) {
  const { db } = deps;
  const rows = await db.outbox.findMany({
    where: { status: 'pending', nextAttemptAt: { lte: new Date() } },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }], take: BATCH,
  });
  for (const row of rows) {
    const where = { id: row.id, status: 'pending', attempts: row.attempts };
    try {
      const comment = await db.comment.findUnique({ where: { id: row.commentId } });
      const plan = comment ? await originalPlan(deps, comment, row.audience) : { direct: [], chats: [] };
      const targets = [
        ...plan.direct.map(d => ({ kind: 'user', recipient: d.userId, message: JSON.stringify(d.message) })),
        ...plan.chats.map(c => ({ kind: 'chat', recipient: c.chatId, message: JSON.stringify(c.message) })),
      ];
      await db.$transaction(async tx => {
        const claimed = await tx.outbox.updateMany({
          where, data: { status: targets.length ? 'delivering' : 'sent', lastError: null },
        });
        if (claimed.count && targets.length) {
          await tx.notificationDelivery.createMany({ data: targets.map(t => ({
            ...t, outboxId: row.id, nextAttemptAt: row.nextAttemptAt,
          })) });
        }
      });
    } catch (error) {
      await db.outbox.updateMany({ where, data: retry(row.attempts + 1, error) });
    }
  }
  return rows.length;
}

async function eligibleMessage(deps: Deps, target: Receipt): Promise<ImMessage | undefined> {
  const comment = await deps.db.comment.findUnique({ where: { id: target.outbox.commentId } });
  if (!comment || comment.retracted) return;
  const plan = await planDelivery(deps.db, comment, deps.config.publicUrl);
  if (target.kind === 'chat') return plan.chats.find(c => c.chatId === target.recipient)?.message;
  const direct = plan.direct.find(d => d.userId === target.recipient);
  if (!direct) return;
  // A persisted UUID is tied to the original message. Do not resend the superseded body of an edited comment.
  if (comment.editedAt && JSON.stringify(direct.message.lines) !== JSON.stringify((JSON.parse(target.message) as ImMessage).lines)) return;
  return direct.message;
}

async function deliver(deps: Deps, target: Receipt, address: string) {
  const receipts = deps.db.notificationDelivery;
  const leaseToken = randomUUID();
  const now = new Date();
  const owned = { id: target.id, status: 'pending', leaseToken };
  const claimed = await receipts.updateMany({
    where: { id: target.id, status: 'pending', nextAttemptAt: target.nextAttemptAt, leaseToken: target.leaseToken },
    data: { leaseToken, nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
  });
  if (!claimed.count) return;
  const current = await eligibleMessage(deps, target);
  if (!current) {
    await receipts.updateMany({ where: owned, data: { status: 'skipped', leaseToken: null, lastError: null } });
    return;
  }
  const appId = deps.config.feishu?.appId ?? null;
  const appChanged = target.firstSendAt && target.sendingAppId !== appId;
  if (appChanged || (target.firstSendAt && now.getTime() - target.firstSendAt.getTime() > SAFE_RETRY_WINDOW_MS)) {
    await receipts.updateMany({ where: owned, data: {
      status: 'uncertain', leaseToken: null, lastError: appChanged
        ? '上次发送结果未确认，发送应用已切换' : '上次发送结果未确认，已超出飞书幂等重试时限',
    } });
    return;
  }

  try {
    if (target.kind === 'chat' && deps.config.feishu?.tenantKey.trim()) {
      if (!deps.im.isInChat || !deps.im.isInternalPrivateChat) throw new Error('无法核实飞书群成员和群属性');
      const joined = await deps.im.isInChat(address);
      if (!joined || !await deps.im.isInternalPrivateChat(address)) {
        await receipts.updateMany({ where: owned, data: {
          status: 'skipped', leaseToken: null,
          lastError: joined ? '群已不属于当前企业私有群' : '当前应用机器人已不在群内',
        } });
        return;
      }
    }
    const saved = JSON.parse(target.message) as ImMessage;
    // Upgrade unsent legacy cards using the already authorized event and recipient.
    const legacy = saved.link && (!saved.agentLink || 'agentPrompt' in saved);
    const message = legacy ? current : { ...saved, link: current.link, agentLink: current.agentLink };
    const sending = await receipts.updateMany({ where: owned, data: {
      firstSendAt: target.firstSendAt ?? new Date(), sendingAppId: appId, nextAttemptAt: new Date(Date.now() + LEASE_MS),
    } });
    if (!sending.count) return;
    if (target.kind === 'chat') await deps.im.sendToChat(address, message, target.id);
    else await deps.im.sendDirect(address, message, target.id);
  } catch (error) {
    await receipts.updateMany({ where: owned, data: { ...retry(target.attempts + 1, error), leaseToken: null } });
    return;
  }
  await receipts.updateMany({
    where: owned, data: { status: 'sent', attempts: { increment: 1 }, lastError: null, leaseToken: null },
  });
}

export async function processOutbox(deps: Deps): Promise<number> {
  if (!deps.config.notificationsEnabled || deps.im.name === 'noop') return 0;
  const { db } = deps;
  const planned = await planEvents(deps);
  const due = { status: 'pending', nextAttemptAt: { lte: new Date() } };
  const dueOfKind = (kind: string) => db.notificationDelivery.findMany({
    where: { ...due, kind }, orderBy: [{ nextAttemptAt: 'asc' }, { outbox: { createdAt: 'asc' } }, { id: 'asc' }], take: BATCH,
    include: { outbox: { select: { commentId: true } } },
  });
  // Waiting for directory identities never uses the chat budget.
  const [chats, people] = await Promise.all([dueOfKind('chat'), dueOfKind('user')]);
  for (const chat of chats) await deliver(deps, chat, chat.recipient);
  if (people.length) {
    const enabled = new Set((await db.user.findMany({
      where: { id: { in: people.map(t => t.recipient) }, notifyEnabled: true }, select: { id: true },
    })).map(u => u.id));
    let addresses = new Map<string, string>();
    let lookupError = '等待绑定当前飞书应用的用户身份';
    try {
      addresses = await resolveFeishuRecipients(deps, [...enabled]);
    } catch (error) {
      lookupError = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    }
    for (const target of people) {
      const address = addresses.get(target.recipient);
      if (address) {
        await deliver(deps, target, address);
      } else {
        const waiting = enabled.has(target.recipient) && await eligibleMessage(deps, target);
        await db.notificationDelivery.updateMany({
          where: { id: target.id, ...due },
          data: waiting
            ? { nextAttemptAt: new Date(Date.now() + IDENTITY_RETRY_MS), lastError: lookupError, leaseToken: null }
            : { status: 'skipped', lastError: null, leaseToken: null },
        });
      }
    }
  }

  // Also finishes events whose last send was committed immediately before a worker restart.
  const ended = { status: 'delivering', deliveries: { none: { status: 'pending' } } };
  await db.outbox.updateMany({ where: { ...ended, deliveries: {
    ...ended.deliveries, some: { status: { in: ['failed', 'uncertain'] } },
  } }, data: { status: 'failed', lastError: '部分通知未确认送达，详见各收件人的投递记录' } });
  await db.outbox.updateMany({ where: {
    status: 'delivering', deliveries: { none: { status: { notIn: ['sent', 'skipped'] } } },
  }, data: { status: 'sent', lastError: null } });
  return planned + chats.length + people.length;
}

/** 启动后台轮询；返回停止函数。 */
export function startWorker(options: Deps, intervalMs = 2000): () => void {
  // 关闭通知时不消费现有队列，重新启用后仍可按正常规则处理。
  const syncInvitations = !!options.config.feishu?.tenantKey && !!options.im.inviteToChat &&
    (options.config.dedicatedFeishuLogin || options.config.pilotFeishuLogin);
  if (options.im.name === 'noop' || (!options.config.notificationsEnabled && !syncInvitations)) return () => {};
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      await processOutbox(options);
    } catch (error) {
      console.error('通知 worker 出错', error);
    }
    try {
      await retryNodeInvitations(options);
    } catch (error) {
      console.error('群成员补邀出错', error);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, intervalMs);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
