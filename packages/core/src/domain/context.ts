import type { Via } from '../contracts/enums.ts';
import type { Db } from '../db.ts';

/** 发起写操作的人，以及是否经由 Agent（附客户端名称）。 */
export interface Actor {
  userId: string;
  via: Via;
  clientName: string | null;
}

/** 每个领域命令和查询的上下文。 */
export interface Ctx {
  db: Db;
  actor: Actor;
}
