// 测试辅助：为每个测试建一个独立的 SQLite 库，并应用迁移。
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Via } from './contracts/enums.ts';
import { createDb, type Db } from './db.ts';
import type { Ctx } from './domain/context.ts';
import { upsertUser } from './domain/users.ts';

const coreDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function createTestDb(): Promise<Db> {
  const dir = mkdtempSync(join(tmpdir(), 'vspace-test-'));
  const url = `file:${join(dir, 'test.sqlite')}`;
  execFileSync('node', [join(coreDir, 'scripts', 'db.mjs'), 'migrate'], {
    env: { ...process.env, DB_PROVIDER: 'sqlite', DATABASE_URL: url },
    stdio: 'pipe',
  });
  return createDb(url);
}

export async function createTestUser(db: Db, name: string, via: Via = 'web'): Promise<Ctx> {
  const user = await upsertUser(db, { imUserId: `test_${name}`, name });
  return { db, actor: { userId: user.id, via, clientName: via === 'agent' ? 'test-agent' : null } };
}
