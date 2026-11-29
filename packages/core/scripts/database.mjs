import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const provider = process.env.DB_PROVIDER || process.env.DB_DRIVER || 'sqlite';
if (!['sqlite', 'postgresql'].includes(provider)) throw Error('Invalid database provider');
const dir = resolve(root, 'prisma', provider);
mkdirSync(dir, { recursive: true });
const schema = resolve(dir, 'schema.prisma');
writeFileSync(
  schema,
  readFileSync(resolve(root, 'prisma/schema.template.prisma'), 'utf8').replace(
    '__PROVIDER__',
    provider,
  ),
);
const action = process.argv[2] || 'generate';
const env = {
  ...process.env,
  DATABASE_URL:
    process.env.DATABASE_URL ||
    (provider === 'sqlite' ? `file:${resolve(root, '../../vspace.sqlite')}` : ''),
};
const run = (args) => {
  const p = spawnSync(
    'pnpm',
    ['exec', 'prisma', ...args, ...(action === 'diff' ? [] : ['--schema', schema])],
    {
      cwd: root,
      env,
      stdio: 'inherit',
    },
  );
  if (p.status !== 0) process.exit(p.status || 1);
};
if (action === 'generate') run(['generate']);
else if (action === 'migrate') {
  run(['generate']);
  run(['migrate', 'deploy']);
} else if (action === 'diff')
  run(['migrate', 'diff', '--from-empty', '--to-schema-datamodel', schema, '--script']);
else throw Error('Unknown action');
