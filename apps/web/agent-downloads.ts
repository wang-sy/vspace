// Ship the CLI and the single-file Codex skill alongside the frontend that advertises them.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Plugin } from 'vite';

const exec = promisify(execFile);
const cliRoot = fileURLToPath(new URL('../cli/', import.meta.url));
const skill = new URL('../../packages/skill/SKILL.md', import.meta.url);

async function releaseFiles() {
  const dir = await mkdtemp(join(tmpdir(), 'vspace-pack-'));
  try {
    const archive = join(dir, 'vspace-cli.tgz');
    await exec('pnpm', ['--config.ignore-scripts=true', 'pack', '--out', archive], { cwd: cliRoot });
    return [
      { path: '/downloads/vspace/SKILL.md', type: 'text/markdown; charset=utf-8', bytes: await readFile(skill) },
      { path: '/downloads/vspace/vspace-cli.tgz', type: 'application/gzip', bytes: await readFile(archive) },
    ];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function agentDownloads(): Plugin {
  return {
    name: 'vspace-agent-downloads',
    async generateBundle() {
      for (const file of await releaseFiles()) {
        this.emitFile({ type: 'asset', fileName: file.path.slice(1), source: file.bytes });
      }
    },
    async configureServer(server) {
      const files = await releaseFiles();
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0];
        if (!path?.startsWith('/downloads/')) return next();
        const file = files.find(f => f.path === path);
        if (!file || !['GET', 'HEAD'].includes(req.method ?? '')) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-cache' });
        res.end(req.method === 'HEAD' ? undefined : file.bytes);
      });
    },
  };
}
