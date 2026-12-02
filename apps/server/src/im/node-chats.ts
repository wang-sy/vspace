import { randomUUID } from 'node:crypto';
import { bindNodeChat, type ChatNode, type Ctx, type Db } from '@vspace/core';
import { z } from 'zod';
import { HttpError, type Deps } from '../http.ts';
import { resolveFeishuRecipients } from './recipients.ts';

export { verifyChatBinding } from './node-chat-target.ts';
import { appIdForChat, chatIdInput, loadNode, verifyChatBinding } from './node-chat-target.ts';
import { syncNodeInvitations } from './node-chat-invitations.ts';

function parseChatReference(value: string) {
  if (value.startsWith('oc_')) return chatIdInput.parse(value);
  let url: URL;
  try { url = new URL(value); } catch { throw new HttpError(400, 'invalid', '请提供以 oc_ 开头的群 ID，或包含 openChatId 的飞书群链接'); }
  if (!['https://applink.feishu.cn', 'https://applink.larksuite.com'].includes(url.origin) ||
      url.username || url.password || url.pathname !== '/client/chat/open' || url.searchParams.getAll('openChatId').length !== 1) {
    throw new HttpError(400, 'invalid', '请从飞书群设置复制群 ID，或粘贴包含 openChatId 的打开群聊链接');
  }
  return chatIdInput.parse(url.searchParams.get('openChatId'));
}

export const chatActionInput = z.object({
  action: z.enum(['create', 'bind']),
  chatId: z.string().trim().min(1).max(2048).nullable().optional(),
});
export const nodeChatToolInput = chatActionInput.extend({ nodeType: z.enum(['topic', 'requirement', 'task']), id: z.string().min(1) });
type ChatAction = z.infer<typeof chatActionInput>;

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
    const chatId = action.chatId === null ? null : parseChatReference(action.chatId);
    if (chatId) await verifyChatBinding(deps, chatId);
    await bindNodeChat(ctx, node, current.chatId, chatId);
    return { chatId, created: false, uninvitedCount: 0, pendingCount: 0 };
  }
  if (action.chatId !== undefined) throw new HttpError(400, 'invalid', '指定已有群时请选择绑定操作');
  const appId = appIdForChat(deps);
  const { im } = deps;
  if (!im.createChat || !im.inviteToChat || !im.missingChatMembers) throw new HttpError(503, 'feishu_unavailable', 'VSpace 飞书机器人尚未配置');
  const users = [...new Set([ctx.actor.userId, ...current.users].filter((id): id is string => !!id))];
  let chatId = current.chatId;
  let created = false;
  if (!chatId) {
    if (!(await resolveFeishuRecipients(deps, users)).size) throw new HttpError(409, 'recipients_unavailable', '尚未取得相关成员在 VSpace 飞书应用中的身份，暂时无法建群');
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
  const outcome = await syncNodeInvitations(deps, node, chatId, ctx.actor.userId);
  return { chatId, created, ...outcome };
}
