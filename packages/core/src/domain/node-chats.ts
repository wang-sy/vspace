import type { Ctx } from './context.ts';
import { conflict } from './errors.ts';
import { modifiedBy, recordEvent } from './journal.ts';

export type ChatNode = { type: 'topic' | 'requirement' | 'task'; id: string };

/** Bind and journal together. A slow remote create must not overwrite a newer binding. */
export async function bindNodeChat(ctx: Ctx, node: ChatNode, previous: string | null, chatId: string | null, requestId?: string) {
  return ctx.db.$transaction(async (tx) => {
    const key = { nodeType: node.type, nodeId: node.id };
    if (requestId) {
      const reserved = await tx.nodeChatCreation.deleteMany({ where: { ...key, requestId } });
      if (!reserved.count) {
        const select = { where: { id: node.id }, select: { chatId: true } };
        const current = node.type === 'topic' ? await tx.topic.findUnique(select)
          : node.type === 'task' ? await tx.task.findUnique(select) : await tx.requirement.findUnique(select);
        if (current?.chatId === chatId) return false;
        throw conflict('群绑定已被其他操作修改，请刷新后查看');
      }
    } else if (previous !== chatId || chatId) {
      await tx.nodeChatCreation.deleteMany({ where: key });
    } else if (await tx.nodeChatCreation.findUnique({ where: { nodeType_nodeId: key } })) {
      throw conflict('建群结果尚未确认，请先核对飞书中的群，再绑定实际群 ID');
    }
    if (previous === chatId) return false;
    const args = { where: { id: node.id, chatId: previous }, data: { chatId, ...modifiedBy(ctx.actor) } };
    const result = node.type === 'topic' ? await tx.topic.updateMany(args)
      : node.type === 'task' ? await tx.task.updateMany(args) : await tx.requirement.updateMany(args);
    if (!result.count) throw conflict('群绑定已被其他操作修改，请刷新后查看');
    await recordEvent(tx, ctx.actor, node, { kind: 'changed', changes: [{ field: 'chatId', from: previous, to: chatId }] });
    return true;
  });
}
