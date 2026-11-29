import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;

const repoDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

/** 未设置 DATABASE_URL 时使用仓库内 data/vspace.sqlite，与 scripts/db.mjs 保持一致。 */
export function databaseUrl(): string {
  return process.env.DATABASE_URL || `file:${join(repoDir, 'data', 'vspace.sqlite')}`;
}

export function createDb(url = databaseUrl()): Db {
  return new PrismaClient({ datasources: { db: { url } } });
}
