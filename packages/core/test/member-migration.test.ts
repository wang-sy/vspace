import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDb } from '../src/db.ts';

const coreDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sqliteDir = join(coreDir, 'prisma', 'sqlite');

describe('成员迁移', () => {
  it('从旧结构升级时保留所有职责，包括同一人的多个职责', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vspace-member-migration-'));
    const schema = join(dir, 'schema.prisma');
    const migrations = join(dir, 'migrations');
    const url = `file:${join(dir, 'test.sqlite')}`;
    const db = createDb(url);
    const migrate = () => execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy', '--schema', schema], {
      cwd: coreDir,
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    });

    try {
      cpSync(join(sqliteDir, 'schema.prisma'), schema);
      mkdirSync(migrations);
      for (const entry of ['migration_lock.toml', '0001_init', '0002_remove_decisions']) {
        cpSync(join(sqliteDir, 'migrations', entry), join(migrations, entry), { recursive: true });
      }
      migrate();
      await db.$executeRawUnsafe(`INSERT INTO "Requirement" ("id", "title", "type", "priority", "status", "ownerId", "createdById", "createdVia", "updatedById") VALUES ('r1', '需求', 'product', 'P2', 'backlog', 'u1', 'u1', 'web', 'u1')`);
      await db.$executeRawUnsafe(`INSERT INTO "RequirementParticipant" ("requirementId", "userId") VALUES ('r1', 'u1'), ('r1', 'u2')`);
      await db.$executeRawUnsafe(`INSERT INTO "Task" ("id", "title", "requirementId", "type", "priority", "status", "assigneeId", "reviewerId", "createdById", "createdVia", "updatedById") VALUES ('t1', '任务', 'r1', 'task', 'P2', 'todo', 'u2', 'u2', 'u1', 'web', 'u1')`);
      await db.$executeRawUnsafe(`INSERT INTO "Requirement" ("id", "title", "type", "priority", "status", "createdById", "createdVia", "updatedById") VALUES ('r2', '无成员需求', 'product', 'P2', 'backlog', 'u1', 'web', 'u1')`);
      await db.$executeRawUnsafe(`INSERT INTO "Task" ("id", "title", "type", "priority", "status", "createdById", "createdVia", "updatedById") VALUES ('t2', '无成员任务', 'task', 'P2', 'todo', 'u1', 'web', 'u1')`);
      cpSync(join(sqliteDir, 'migrations', '0003_members'), join(migrations, '0003_members'), { recursive: true });
      migrate();
      migrate(); // 重新部署迁移不会重复搬迁

      const members = await db.$queryRawUnsafe<{ nodeType: string; nodeId: string; userId: string; duty: string; role: string | null }[]>(
        'SELECT "nodeType", "nodeId", "userId", "duty", "role" FROM "Member" ORDER BY "nodeType", "nodeId", "userId", "duty"',
      );
      expect(members).toEqual([
        { nodeType: 'requirement', nodeId: 'r1', userId: 'u1', duty: 'member', role: null },
        { nodeType: 'requirement', nodeId: 'r1', userId: 'u1', duty: 'owner', role: null },
        { nodeType: 'requirement', nodeId: 'r1', userId: 'u2', duty: 'member', role: null },
        { nodeType: 'task', nodeId: 't1', userId: 'u2', duty: 'owner', role: null },
        { nodeType: 'task', nodeId: 't1', userId: 'u2', duty: 'reviewer', role: null },
      ]);
      const requirements = await db.$queryRawUnsafe<{ id: string; title: string }[]>(
        'SELECT "id", "title" FROM "Requirement" ORDER BY "id"',
      );
      expect(requirements).toEqual([{ id: 'r1', title: '需求' }, { id: 'r2', title: '无成员需求' }]);
      const tasks = await db.$queryRawUnsafe<{ id: string; title: string }[]>(
        'SELECT "id", "title" FROM "Task" ORDER BY "id"',
      );
      expect(tasks).toEqual([{ id: 't1', title: '任务' }, { id: 't2', title: '无成员任务' }]);
      await expect(db.$executeRawUnsafe(
        `INSERT INTO "Member" ("nodeType", "nodeId", "userId", "duty") VALUES ('task', 't1', 'u2', 'owner')`,
      )).rejects.toThrow();
    } finally {
      await db.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
