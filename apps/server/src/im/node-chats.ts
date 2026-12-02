import { randomUUID } from 'node:crypto';
import { bindNodeChat, type ChatNode, type Ctx, type Db } from '@vspace/core';
import { z } from 'zod';
import { HttpError, type Deps } from '../http.ts';
import { resolveFeishuRecipients } from './recipients.ts';

const chatIdInput = z.string().trim().max(100).regex(/^oc_[a-zA-Z0-9_-]+$/, '请填写以 oc_ 开头的飞书群 ID');
export const chatActionInput = z.object({
  action: z.enum(['create', 'bind']),
  chatId: chatIdInput.nullable().optional(),
});
export const nodeChatToolInput = chatActionInput.extend({ nodeType: z.enum(['topic', 'requirement', 'task']), id: z.string().min(1) });
type ChatAction = z.infer<typeof chatActionInput>;

async function loadNode(db: Db, node: ChatNode) {
  const members = (type: 'requirement' | 'task', id: string) => db.member.findMany({
    where: { nodeType: type, nodeId: id }, select: { userId: true },
  });
  if (node.type === 'topic') {
    const topic = await db.topic.findUnique({ where: { id: node.id } });
    if (!topic) throw new HttpError(404, 'not_found', '找不到 Topic');
    return { title: topic.name, chatId: topic.chatId, users: [topic.createdById, topic.ownerId] };
  }
  const task = node.type === 'task' ? await db.task.findUnique({ where: { id: node.id } }) : null;
  if (node.type === 'task' && !task) throw new HttpError(404, 'not_found', '找不到任务');
  const reqId = task ? task.requirementId : node.id;
  const req = reqId ? await db.requirement.findUnique({ where: { id: reqId } }) : null;
  const current = task ?? req;
  if (!current) throw new HttpError(404, 'not_found', '找不到需求');
  const people = await members(node.type, node.id);
  const users: (string | null)[] = [current.createdById, ...people.map(m => m.userId)];
  if (task && req) {
    for (const m of await members('requirement', req.id)) users.push(m.userId);
  } else if (current.topicId) {
    const topic = await db.topic.findUnique({ where: { id: current.topicId }, select: { ownerId: true } });
    users.push(topic?.ownerId ?? null);
  }
  return { title: current.title, chatId: current.chatId, users };
}

function appIdForChat(deps: Deps) {
  const { dedicatedFeishuLogin, pilotFeishuLogin, feishu } = deps.config;
  if ((!dedicatedFeishuLogin && !pilotFeishuLogin) || !feishu?.tenantKey.trim()) {
    throw new HttpError(503, 'feishu_unavailable', '请先配置并启用 VSpace 专属飞书应用');
  }
  return feishu.appId;
}

export async function verifyChatBinding(deps: Deps, chatId: string) {
  appIdForChat(deps);
  const id = chatIdInput.parse(chatId);
  if (!deps.im.isInChat || !deps.im.isInternalPrivateChat) throw new HttpError(503, 'feishu_unavailable', 'VSpace 飞书机器人尚未配置');
  try {
    if (!await deps.im.isInChat(id)) throw new HttpError(400, 'bot_not_in_chat', '请先将 VSpace 机器人加入这个群，再绑定群 ID');
    if (!await deps.im.isInternalPrivateChat(id)) throw new HttpError(400, 'chat_scope', '仅可绑定本企业的飞书私有群，请确认群类型');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'chat_verification_failed', '飞书未能核实群成员和群属性，请检查机器人权限及群 ID 后重试');
  }
}

/** Existing create/update callers may still provide chatId inline. Verify those bindings too. */
export async function withVerifiedChat<T extends { chatId?: string | null }>(deps: Deps, input: T) {
  if (input.chatId != null) await verifyChatBinding(deps, input.chatId);
  return input;
}

async function reserveChat(db: Db, node: ChatNode, appId: string) {
  const key = { nodeType: node.type, nodeId: node.id };
  try {
    return await db.nodeChatCreation.create({ data: { ...key, appId, requestId: randomUUID() } });
  } catch (e) {
    if (!(e instanceof Error && 'code' in e && e.code === 'P2002')) throw e;
    const existing = await db.nodeChatCreation.findUnique({ where: { nodeType_nodeId: key } });
    if (!existing) throw new HttpError(409, 'chat_binding_changed', '群绑定正在更新，请刷新后重试');
    if (existing.appId !== appId) throw new HttpError(409, 'chat_app_changed', '建群时使用的应用已变更，请先核对并绑定实际群 ID');
    return existing;
  }
}

export async function manageNodeChat(deps: Deps, ctx: Ctx, node: ChatNode, action: ChatAction) {
  const current = await loadNode(deps.db, node);
  if (action.action === 'bind') {
    if (action.chatId === undefined) throw new HttpError(400, 'invalid', '请提供群 ID，解除绑定时传 null');
    if (action.chatId) await verifyChatBinding(deps, action.chatId);
    await bindNodeChat(ctx, node, current.chatId, action.chatId);
    return { chatId: action.chatId, created: false, uninvitedCount: 0, pendingCount: 0 };
  }
  if (action.chatId !== undefined) throw new HttpError(400, 'invalid', '指定已有群时请选择绑定操作');
  const appId = appIdForChat(deps);
  const { im } = deps;
  if (!im.createChat || !im.inviteToChat || !im.missingChatMembers) throw new HttpError(503, 'feishu_unavailable', 'VSpace 飞书机器人尚未配置');
  const users = [...new Set([ctx.actor.userId, ...current.users].filter((id): id is string => !!id))];
  const resolved = await resolveFeishuRecipients(deps, users);
  const ids = [...new Set(users.flatMap(user => resolved.get(user) ?? []))];
  let uninvitedCount = users.filter(user => !resolved.has(user)).length;
  let pendingCount = 0;
  let chatId = current.chatId;
  let created = false;
  if (!chatId) {
    if (!ids.length) throw new HttpError(409, 'recipients_unavailable', '尚未取得相关成员在 VSpace 飞书应用中的身份，暂时无法建群');
    const operation = await reserveChat(deps.db, node, appId);
    // Recheck after reservation in case another process finished between the initial read and the insert.
    const latest = await loadNode(deps.db, node);
    if (latest.chatId) {
      await deps.db.nodeChatCreation.deleteMany({ where: { requestId: operation.requestId } });
      chatId = latest.chatId;
    } else {
      chatId = operation.chatId;
      if (!chatId) {
        // The provider guarantees one chat for a UUID for 10h. An ambiguous old response needs reconciliation.
        if (Date.now() - operation.startedAt.getTime() >= 9.9 * 60 * 60 * 1000) {
          throw new HttpError(409, 'chat_reconciliation', '上次建群结果待核实，请在飞书核对后绑定群 ID');
        }
        const label = { topic: 'Topic', requirement: '需求', task: '任务' }[node.type];
        try {
          chatId = await im.createChat('VSpace · ' + label + ' · ' + current.title, operation.requestId);
        } catch {
          throw new HttpError(502, 'chat_create_failed', '飞书未确认建群，请检查应用权限并重试，重试将沿用本次建群请求');
        }
        await deps.db.nodeChatCreation.updateMany({ where: { requestId: operation.requestId }, data: { chatId } });
      }
      await verifyChatBinding(deps, chatId);
      created = await bindNodeChat(ctx, node, null, chatId, operation.requestId);
    }
  }
  if (!created) await verifyChatBinding(deps, chatId);
  const warning = '飞书未确认邀请结果，可在群绑定处重试同步成员';
  let missing: string[];
  try {
    missing = await im.missingChatMembers(chatId, ids);
  } catch {
    return { chatId, created, uninvitedCount: uninvitedCount + ids.length, pendingCount, warning };
  }
  let invitationFailed = false;
  for (let offset = 0; offset < missing.length; offset += 50) {
    const batch = missing.slice(offset, offset + 50);
    try {
      const result = await im.inviteToChat(chatId, batch);
      uninvitedCount += new Set(result.failed).size;
      pendingCount += new Set(result.pending).size;
    } catch {
      uninvitedCount += batch.length;
      invitationFailed = true;
    }
  }
  return { chatId, created, uninvitedCount, pendingCount, ...(invitationFailed && { warning }) };
}
