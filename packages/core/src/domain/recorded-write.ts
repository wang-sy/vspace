import type { Tx } from '../db.ts';
import type { Ctx } from './context.ts';
import { conflict } from './errors.ts';

/** Claim a caller-supplied key and commit its resource ID with the business mutation. */
export async function recordedWrite(ctx: Ctx, write: (tx: Tx) => Promise<string>): Promise<string> {
  const request = ctx.idempotency;
  if (!request) return ctx.db.$transaction(write);

  const { userId } = ctx.actor;
  const { tool, key, inputHash } = request;
  const where = { userId_tool_key: { userId, tool, key } };
  return ctx.db.$transaction(async tx => {
    // Both supported databases wait for a concurrent transaction holding this key.
    // Starting with an insert also avoids upgrading a SQLite read lock to a write lock.
    const claimed = await tx.$executeRaw`
      INSERT INTO "ToolWriteReceipt" ("userId", "tool", "key", "inputHash")
      VALUES (${userId}, ${tool}, ${key}, ${inputHash})
      ON CONFLICT ("userId", "tool", "key") DO NOTHING
    `;
    if (!claimed) {
      const prior = await tx.toolWriteReceipt.findUniqueOrThrow({ where });
      if (prior.inputHash !== inputHash) throw conflict('这个 idempotencyKey 已用于不同的参数，请为新的操作使用新键');
      if (!prior.resourceId) throw new Error('工具写入记录缺少资源 ID');
      return prior.resourceId;
    }
    const resourceId = await write(tx);
    await tx.toolWriteReceipt.update({ where, data: { resourceId } });
    return resourceId;
  });
}
