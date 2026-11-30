// 通知 worker：轮询 outbox，按规则发 IM 消息。失败只影响通知本身，按退避重试。
import type { Db } from '@vspace/core';
import type { ImAdapter } from '../im/adapter.ts';
import { planDelivery } from './rules.ts';

const MAX_ATTEMPTS = 5;
const BATCH = 20;

/** 开发登录和测试用户没有真实的 IM 账号，不发私聊。 */
const isRealImUser = (imUserId: string) => !imUserId.startsWith('dev_') && !imUserId.startsWith('test_');

export interface WorkerOptions {
  db: Db;
  im: ImAdapter;
  publicUrl: string;
  enabled: boolean;
}

/** 处理一批到期的 outbox 记录，返回处理条数。 */
export async function processOutbox(options: WorkerOptions): Promise<number> {
  const { db, im } = options;
  const rows = await db.outbox.findMany({
    where: { status: 'pending', nextAttemptAt: { lte: new Date() } },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
  });
  for (const row of rows) {
    if (!options.enabled) {
      await db.outbox.update({ where: { id: row.id }, data: { status: 'skipped' } });
      continue;
    }
    try {
      const comment = await db.comment.findUnique({ where: { id: row.commentId } });
      if (comment) {
        const plan = await planDelivery(db, comment, options.publicUrl);
        const users = await db.user.findMany({
          where: { id: { in: plan.direct.map((d) => d.userId) } },
          select: { id: true, imUserId: true },
        });
        const imIds = new Map(users.map((u) => [u.id, u.imUserId]));
        for (const d of plan.direct) {
          const imUserId = imIds.get(d.userId);
          if (imUserId && isRealImUser(imUserId)) await im.sendDirect(imUserId, d.message);
        }
        for (const chat of plan.chats) await im.sendToChat(chat.chatId, chat.message);
      }
      await db.outbox.update({ where: { id: row.id }, data: { status: 'sent', attempts: row.attempts + 1 } });
    } catch (error) {
      const attempts = row.attempts + 1;
      const failed = attempts >= MAX_ATTEMPTS;
      await db.outbox.update({
        where: { id: row.id },
        data: {
          attempts,
          status: failed ? 'failed' : 'pending',
          lastError: error instanceof Error ? error.message.slice(0, 500) : String(error),
          nextAttemptAt: new Date(Date.now() + 2 ** attempts * 30_000),
        },
      });
      console.warn(`通知发送失败（第 ${attempts} 次）：`, error instanceof Error ? error.message : error);
    }
  }
  return rows.length;
}

/** 启动后台轮询；返回停止函数。 */
export function startWorker(options: WorkerOptions, intervalMs = 2000): () => void {
  // 关闭通知时不消费现有队列，重新启用后仍可按正常规则处理。
  if (!options.enabled) return () => {};
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      await processOutbox(options);
    } catch (error) {
      console.error('通知 worker 出错', error);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, intervalMs);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
