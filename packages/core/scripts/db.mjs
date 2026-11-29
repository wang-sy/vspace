#!/usr/bin/env node
// 数据库脚本：按 DB_PROVIDER 生成对应的 Prisma schema、客户端和迁移。
//
//   node packages/core/scripts/db.mjs generate          生成 Prisma Client
//   node packages/core/scripts/db.mjs migrate           应用迁移（启动前执行）
//   node packages/core/scripts/db.mjs new-migration <n> 为 sqlite 和 postgresql 各生成一份迁移
//
// 只有一份源 schema（prisma/schema.prisma）；这里把 provider 替换后写到 prisma/<provider>/。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const coreDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = resolve(coreDir, '../..');
const providers = ['sqlite', 'postgresql'];

function currentProvider() {
  const value = process.env.DB_PROVIDER || 'sqlite';
  if (!providers.includes(value)) {
    throw new Error(`DB_PROVIDER 只能是 ${providers.join(' / ')}，当前为 ${value}`);
  }
  return value;
}

export function defaultDatabaseUrl(provider) {
  if (provider === 'sqlite') return `file:${join(repoDir, 'data', 'vspace.sqlite')}`;
  throw new Error('使用 PostgreSQL 时必须设置 DATABASE_URL');
}

function writeSchema(provider) {
  const source = readFileSync(join(coreDir, 'prisma', 'schema.prisma'), 'utf8');
  const schema = source.replace('provider = "sqlite"', `provider = "${provider}"`);
  const dir = join(coreDir, 'prisma', provider);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'schema.prisma');
  writeFileSync(file, schema);
  return file;
}

function prisma(args, env = {}) {
  execFileSync('pnpm', ['exec', 'prisma', ...args], {
    cwd: coreDir,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
}

function prismaOutput(args, env = {}) {
  return execFileSync('pnpm', ['exec', 'prisma', ...args], {
    cwd: coreDir,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function databaseEnv(provider) {
  const url = process.env.DATABASE_URL || defaultDatabaseUrl(provider);
  if (provider === 'sqlite' && url.startsWith('file:')) {
    mkdirSync(dirname(url.slice('file:'.length)), { recursive: true });
  }
  return { DATABASE_URL: url };
}

function generate() {
  const provider = currentProvider();
  const schema = writeSchema(provider);
  prisma(['generate', '--schema', schema], { DATABASE_URL: 'file:./unused.sqlite' });
}

function migrate() {
  const provider = currentProvider();
  const schema = writeSchema(provider);
  prisma(['migrate', 'deploy', '--schema', schema], databaseEnv(provider));
}

function newMigration(name) {
  if (!name || !/^[a-z0-9_]+$/.test(name)) {
    throw new Error('迁移名只能包含小写字母、数字和下划线');
  }
  for (const provider of providers) {
    const schema = writeSchema(provider);
    const migrationsDir = join(coreDir, 'prisma', provider, 'migrations');
    mkdirSync(migrationsDir, { recursive: true });
    const existing = readdirSync(migrationsDir).filter((entry) => /^\d+_/.test(entry));
    const from = existing.length === 0 ? ['--from-empty'] : ['--from-migrations', migrationsDir];
    const shadow = [];
    if (existing.length > 0) {
      if (provider === 'sqlite') {
        const dir = mkdtempSync(join(tmpdir(), 'vspace-shadow-'));
        shadow.push('--shadow-database-url', `file:${join(dir, 'shadow.sqlite')}`);
      } else if (process.env.SHADOW_DATABASE_URL) {
        shadow.push('--shadow-database-url', process.env.SHADOW_DATABASE_URL);
      } else {
        throw new Error('为 PostgreSQL 生成增量迁移需要设置 SHADOW_DATABASE_URL');
      }
    }
    const sql = prismaOutput(
      ['migrate', 'diff', ...from, '--to-schema-datamodel', schema, ...shadow, '--script'],
      { DATABASE_URL: provider === 'sqlite' ? 'file:./unused.sqlite' : 'postgresql://unused' },
    );
    const id = String(existing.length + 1).padStart(4, '0');
    const dir = join(migrationsDir, `${id}_${name}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'migration.sql'), sql);
    const lock = join(migrationsDir, 'migration_lock.toml');
    if (!existsSync(lock)) writeFileSync(lock, `provider = "${provider}"\n`);
    console.log(`已生成 ${provider} 迁移：${dir}`);
  }
}

const [command, arg] = process.argv.slice(2);
if (command === 'generate') generate();
else if (command === 'migrate') migrate();
else if (command === 'new-migration') newMigration(arg);
else {
  console.error('用法：db.mjs generate | migrate | new-migration <name>');
  process.exit(1);
}
