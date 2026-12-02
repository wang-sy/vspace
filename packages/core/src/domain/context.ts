import type { Via } from '../contracts/enums.ts';
import type { Db } from '../db.ts';

/** 发起写操作的人，以及是否经由 Agent（附客户端名称）。 */
export interface Actor {
  userId: string;
  via: Via;
  clientName: string | null;
  /** Assigned by the server to its configured import credential. */
  historicalImport?: true;
}

// Legacy private imports only recorded a client label. Preserve their existing redaction.
export const isRestrictedClient = (name: string | null) => /history-intake|历史导入|writer|import|cleanup/i.test(name ?? '');
const externalLabel = 'vspace:v1:';

/** Keep new user-supplied display names distinct from legacy source markers on older schemas. */
export function storedClientName(actor: Actor): string | null {
  if (actor.historicalImport) return 'history-intake';
  const name = actor.clientName;
  if (name && (isRestrictedClient(name) || name.startsWith(externalLabel))) {
    return externalLabel + Buffer.from(name, 'utf8').toString('hex');
  }
  return name;
}

export function displayClientName(stored: string | null): string | null {
  if (!stored?.startsWith(externalLabel)) return stored;
  const encoded = stored.slice(externalLabel.length);
  return /^(?:[0-9a-f]{2})+$/.test(encoded) ? Buffer.from(encoded, 'hex').toString('utf8') : stored;
}

/** 每个领域命令和查询的上下文。 */
export interface Ctx {
  db: Db;
  actor: Actor;
  idempotency?: { tool: string; key: string; inputHash: string };
}
