import { it, expect } from 'vitest';
import { serve } from '@hono/node-server';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../../packages/core/src/index.js';
import { createApp } from '../src/app.js';

it('logs in by device code, exercises CLI commands and revokes the token', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vspace-cli-test-'));
  const db = await openDatabase('sqlite', ':memory:');
  await db.schema.create();
  const server = serve({
    fetch: createApp(db, { devLogin: true, production: false }).fetch,
    port: 0,
  });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server address');
  const base = `http://127.0.0.1:${address.port}`;
  const old = process.env.PUBLIC_URL;
  process.env.PUBLIC_URL = base;
  const cli = resolve('apps/cli/src/index.ts');
  function start(args: string[]) {
    const p = spawn(process.execPath, ['--import', 'tsx', cli, ...args], {
      env: { ...process.env, XDG_CONFIG_HOME: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '',
      stderr = '';
    p.stdout.on('data', (x) => (stdout += x));
    p.stderr.on('data', (x) => (stderr += x));
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (res, rej) => {
        p.on('error', rej);
        p.on('close', (code) => res({ code, stdout, stderr }));
      },
    );
    return { p, done, stderr: () => stderr };
  }
  async function run(...args: string[]): Promise<any> {
    const result = await start(['--json', ...args]).done;
    if (result.code !== 0)
      throw new Error(`CLI ${args.slice(0, 2).join(' ')} failed: ${result.stderr}`);
    return JSON.parse(result.stdout);
  }
  try {
    const login = start(['--server', base, '--json', 'login']);
    for (let i = 0; i < 100 && !login.stderr().includes('设备码：'); i++)
      await new Promise((r) => setTimeout(r, 30));
    const userCode = login.stderr().match(/设备码：([A-F0-9]+)/)?.[1];
    expect(userCode).toBeTruthy();
    const session = await fetch(base + '/auth/dev-login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'CLI Tester' }),
    });
    const cookie = session.headers.get('set-cookie')!.split(';')[0]!;
    const page = await fetch(base + '/auth/device?user_code=' + userCode, { headers: { cookie } });
    const csrf = (await page.text()).match(/name="csrf" value="([^"]+)/)![1]!;
    const approve = await fetch(base + '/auth/device', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ user_code: userCode!, csrf }),
    });
    expect(approve.status).toBe(200);
    const logged = await login.done;
    expect(logged.code).toBe(0);
    expect(JSON.parse(logged.stdout).ok).toBe(true);
    const tokenFile = join(dir, 'vspace', '.env.local');
    expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
    expect(await readFile(join(dir, 'vspace', 'config.json'), 'utf8')).not.toContain(
      'VSPACE_TOKEN',
    );
    expect((await run('whoami')).name).toBe('CLI Tester');
    const topic = await run('topics', 'create', '--data', JSON.stringify({ title: 'CLI topic' }));
    expect((await run('topics', 'list')).some((item: any) => item.id === topic.id)).toBe(true);
    const idea = await run('ideas', 'create', '--data', JSON.stringify({ title: 'CLI idea' }));
    const converted = await run(
      'ideas',
      'convert',
      idea.id,
      '--data',
      JSON.stringify({ title: 'converted' }),
    );
    expect((await run('ideas', 'get', idea.id)).node.id).toBe(idea.id);
    const req = await run('reqs', 'create', '--data', JSON.stringify({ title: 'CLI requirement' }));
    const task = await run(
      'tasks',
      'create',
      '--data',
      JSON.stringify({ title: 'CLI task', requirementId: req.id }),
    );
    await run('tasks', 'update', task.id, '--data', JSON.stringify({ status: '进行中' }));
    expect((await run('reqs', 'get', req.id)).node.status).toBe('进行中');
    expect(
      (await run('reqs', 'list', '--filter', 'topicId=无')).some((item: any) => item.id === req.id),
    ).toBe(true);
    const tag = await run('tags', 'create', '--data', JSON.stringify({ name: 'CLI tag' }));
    await run('tags', 'set', req.id, tag.id);
    expect((await run('tags', 'find', tag.id)).length).toBe(1);
    const comment = await run(
      'comment',
      'add',
      '--data',
      JSON.stringify({
        node: { kind: 'requirement', id: req.id },
        content: 'decision',
        decision: true,
      }),
    );
    await run('link', req.id, converted.id);
    await run('unlink', req.id, converted.id);
    await run('comment', 'edit', comment.id, 'updated decision');
    expect((await run('comment', 'versions', comment.id)).length).toBe(1);
    expect((await run('comment', 'thread', comment.id)).length).toBe(1);
    expect((await run('decisions')).length).toBe(1);
    expect((await run('history', req.id)).length).toBeGreaterThan(0);
    expect(await run('dashboard')).toHaveProperty('team');
    expect(await run('my')).toBeTruthy();
    expect((await run('search', 'CLI requirement')).length).toBe(1);
    const skill = await fetch(base + '/skill/SKILL.md');
    expect(skill.status).toBe(200);
    expect(await skill.text()).toContain('get_requirement');
    const token = (await readFile(tokenFile, 'utf8')).trim().split('=')[1];
    expect((await run('logout')).ok).toBe(true);
    expect((await start(['--json', 'whoami']).done).code).not.toBe(0);
    expect(
      (await fetch(base + '/auth/me', { headers: { authorization: `Bearer ${token}` } })).status,
    ).toBe(401);
    await expect(stat(tokenFile)).rejects.toThrow();
  } finally {
    process.env.PUBLIC_URL = old;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
