import type { ChatNode, Db } from '@vspace/core';
import { z } from 'zod';
import { HttpError, type Deps } from '../http.ts';

export const chatIdInput = z.string().trim().max(100).regex(/^oc_[a-zA-Z0-9_-]+$/, '请填写以 oc_ 开头的飞书群 ID');

export async function loadNode(db: Pick<Db, 'member' | 'task' | 'topic' | 'requirement'>, node: ChatNode) {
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

export function appIdForChat(deps: Deps) {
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
    const policy = deps.im.inspectChat ? await deps.im.inspectChat(id) : { internalPrivate: await deps.im.isInternalPrivateChat(id), approvalRequired: undefined };
    if (!policy.internalPrivate) throw new HttpError(400, 'chat_scope', '仅可绑定本企业的飞书私有群，请确认群类型');
    return policy;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'chat_verification_failed', '飞书未能核实群成员和群属性，请检查机器人权限及群 ID 后重试');
  }
}

