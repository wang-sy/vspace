import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { skillInstallCommand } from '../src/lib/skill-install.ts';

const exec = promisify(execFile);

it('preserves an installed skill after interrupted, rejected, and HTML downloads and allows concurrent updates', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'vspace-skill-'));
  const dir = join(fixture, '.agents/skills/vspace');
  const file = join(dir, 'SKILL.md');
  const released = '---\nname: vspace\n---\nnew version\n';
  const server = createServer((request, response) => {
    if (request.url === '/error') response.writeHead(404).end();
    else if (request.url === '/html') response.end('<html>Sign in</html>');
    else if (request.url === '/interrupted') {
      response.writeHead(200, { 'Content-Length': '2048' });
      response.write('---\nname: vspace\n');
      setImmediate(() => response.destroy());
    } else response.end(released);
  });
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(file, 'previous version');
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const run = (path: string) => exec('/bin/sh', ['-c', skillInstallCommand(base + path).replace('$HOME', '$VSPACE_TEST_ROOT')],
      { env: { ...process.env, VSPACE_TEST_ROOT: fixture } });
    for (const path of ['/error', '/html', '/interrupted']) {
      await expect(run(path)).rejects.toThrow();
      expect(await readFile(file, 'utf8')).toBe('previous version');
      expect(await readdir(dir)).toEqual(['SKILL.md']);
    }
    await Promise.all([run('/skill'), run('/skill')]);
    expect(await readFile(file, 'utf8')).toBe(released);
    expect(await readdir(dir)).toEqual(['SKILL.md']);
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    await rm(fixture, { recursive: true, force: true });
  }
});
