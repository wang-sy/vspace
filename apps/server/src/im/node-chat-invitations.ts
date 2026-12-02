import { randomUUID } from 'node:crypto';
import type { ChatNode, Db } from '@vspace/core';
import { HttpError, type Deps } from '../http.ts';
import { ImRequestRejected } from './adapter.ts';
import { appIdForChat, loadNode, verifyChatBinding } from './node-chat-target.ts';
import { resolveFeishuRecipients } from './recipients.ts';

type Target = { appId: string; tenantKey: string; nodeType: ChatNode['type']; nodeId: string; chatId: string };
type Receipt = Awaited<ReturnType<Db['nodeChatInvitation']['findUniqueOrThrow']>>;

const RETRY_MS = 5 * 60_000;
const LEASE_MS = 3 * 60_000;
const BATCH = 50;

async function processTargets(deps: Deps, target: Target, ids: string[], requestingUser?: string) {
  const { im, db } = deps;
  if (!im.missingChatMembers || !im.inviteToChat || !ids.length) return;
  const receipts = db.nodeChatInvitation;
  const leaseToken = randomUUID();
  const now = new Date();
  const key = { ...target, id: { in: ids } };
  await receipts.updateMany({
    where: { ...key, ...(requestingUser
      ? { OR: [{ leaseToken: null, status: { not: 'sending_no_approval' } }, { nextAttemptAt: { lte: now } }] }
      : { nextAttemptAt: { lte: now } }) },
    data: { leaseToken, nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
  });
  const owned = { ...target, leaseToken };
  const rows = await receipts.findMany({ where: owned });
  if (!rows.length) return;
  const node = { type: target.nodeType, id: target.nodeId };
  async function eligible(candidates: Receipt[]) {
    try {
      const current = await loadNode(db, node);
      const users = new Set([...current.users, requestingUser]);
      const removed = candidates.filter(r => current.chatId !== target.chatId || !users.has(r.userId));
      if (removed.length) await receipts.deleteMany({ where: { ...owned, id: { in: removed.map(r => r.id) } } });
      return candidates.filter(r => current.chatId === target.chatId && users.has(r.userId));
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
      await receipts.deleteMany({ where: owned });
      return [];
    }
  }
  try {
    const relevant = await eligible(rows);
    if (!relevant.length) return;
    const addresses = await resolveFeishuRecipients(deps, relevant.map(r => r.userId));
    const contacts = relevant.flatMap(row => {
      const address = addresses.get(row.userId);
      return address ? [{ row, address }] : [];
    });
    if (!contacts.length) return;
    const policy = await verifyChatBinding(deps, target.chatId);
    const missing = new Set(await im.missingChatMembers(target.chatId, contacts.map(t => t.address)));
    const joined = contacts.filter(t => !missing.has(t.address));
    if (joined.length) await receipts.deleteMany({ where: { ...owned, id: { in: joined.map(t => t.row.id) } } });

    // A lost response can also mean a pending approval. Bots cannot read the approval
    // queue. Keep observing membership in that case instead of issuing a second invite.
    const statuses = policy.approvalRequired === false ? ['waiting', 'sending_no_approval'] : ['waiting'];
    const sendable = contacts.filter(t => missing.has(t.address) && statuses.includes(t.row.status));
    const stillEligible = await eligible(sendable.map(t => t.row));
    const idsToSend = stillEligible.map(r => r.id);
    const ready = { ...owned, id: { in: idsToSend }, status: { in: statuses } };
    const sendStatus = policy.approvalRequired === false ? 'sending_no_approval' : 'sending';
    const started = await receipts.updateMany({ where: ready, data: { status: sendStatus } });
    if (!started.count) return;
    const sending = await receipts.findMany({ where: { ...owned, status: sendStatus, id: { in: idsToSend } } });
    const sendingIds = sending.map(r => addresses.get(r.userId)!);
    if (!sendingIds.length) return;
    let result;
    try {
      result = await im.inviteToChat(target.chatId, sendingIds);
    } catch (error) {
      if (error instanceof ImRequestRejected) {
        await receipts.updateMany({ where: { ...owned, id: { in: sending.map(r => r.id) } }, data: { status: 'waiting' } });
      }
      return;
    }
    const failed = new Set(result.failed);
    const pending = new Set(result.pending);
    const idsFor = (values: Set<string>) => sending.filter(r => values.has(addresses.get(r.userId)!)).map(r => r.id);
    await db.$transaction([
      receipts.updateMany({ where: { ...owned, id: { in: idsFor(failed) } }, data: { status: 'waiting' } }),
      receipts.updateMany({ where: { ...owned, id: { in: idsFor(pending) } }, data: { status: 'approval' } }),
      receipts.deleteMany({ where: { ...owned, id: { in: sending.filter(r => {
        const address = addresses.get(r.userId)!;
        return !failed.has(address) && !pending.has(address);
      }).map(r => r.id) } } }),
    ]);
  } finally {
    await receipts.updateMany({ where: owned, data: { leaseToken: null, nextAttemptAt: new Date(Date.now() + RETRY_MS) } });
  }
}

export async function syncNodeInvitations(deps: Deps, node: ChatNode, chatId: string, actorId: string) {
  const target: Target = {
    appId: appIdForChat(deps), tenantKey: deps.config.feishu!.tenantKey, nodeType: node.type, nodeId: node.id, chatId,
  };
  const requested = await deps.db.$transaction(async tx => {
    const current = await loadNode(tx, node);
    if (current.chatId !== chatId) throw new HttpError(409, 'chat_binding_changed', '群绑定已变更，请刷新后重试');
    const users = [...new Set([actorId, ...current.users].filter((id): id is string => !!id))];
    const rows = [];
    for (const userId of users) {
      const key = { ...target, userId };
      rows.push(await tx.nodeChatInvitation.upsert({
        where: { appId_tenantKey_nodeType_nodeId_chatId_userId: key }, create: key, update: {}, select: { id: true },
      }));
    }
    return rows.map(r => r.id);
  });
  let checkFailed = false;
  for (let pos = 0; pos < requested.length; pos += BATCH) {
    try { await processTargets(deps, target, requested.slice(pos, pos + BATCH), actorId); }
    catch { checkFailed = true; }
  }
  const remaining = await deps.db.nodeChatInvitation.findMany({
    where: { ...target, id: { in: requested } }, select: { status: true },
  });
  const pendingCount = remaining.filter(r => r.status === 'approval').length;
  const uninvitedCount = remaining.length - pendingCount;
  const unknown = remaining.some(r => r.status === 'sending' || r.status === 'sending_no_approval');
  const warning = unknown ? '部分邀请结果待飞书确认，VSpace 将继续核对群成员'
    : uninvitedCount || checkFailed ? 'VSpace 将自动重试尚未入群的成员' : undefined;
  return { pendingCount, uninvitedCount, ...(warning && { warning }) };
}

export async function retryNodeInvitations(deps: Deps) {
  const config = deps.config;
  if ((!config.dedicatedFeishuLogin && !config.pilotFeishuLogin) || !config.feishu?.tenantKey || !deps.im.inviteToChat) return;
  const rows = await deps.db.nodeChatInvitation.findMany({
    where: { appId: config.feishu.appId, tenantKey: config.feishu.tenantKey, nextAttemptAt: { lte: new Date() } },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }], take: BATCH,
  });
  const groups = new Map<string, { target: Target; ids: string[] }>();
  for (const row of rows) {
    if (row.nodeType !== 'task' && row.nodeType !== 'requirement' && row.nodeType !== 'topic') continue;
    const key = JSON.stringify([row.nodeType, row.nodeId, row.chatId]);
    const group = groups.get(key) ?? { target: { appId: row.appId, tenantKey: row.tenantKey, nodeType: row.nodeType, nodeId: row.nodeId, chatId: row.chatId }, ids: [] };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  for (const { target, ids } of groups.values()) {
    try { await processTargets(deps, target, ids); }
    catch { /* Claimed rows have a scheduled retry even when the provider or database is temporarily unavailable. */ }
  }
}
