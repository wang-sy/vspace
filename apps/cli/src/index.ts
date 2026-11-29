#!/usr/bin/env node
import { Command } from 'commander';
import { mkdir, readFile, writeFile, unlink, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'vspace');
const configFile = join(directory, 'config.json');
const tokenFile = join(directory, '.env.local');
const program = new Command()
  .name('vspace')
  .description('VSpace 团队协作 CLI')
  .version('0.1.0')
  .option('--server <url>', '服务地址，覆盖已保存的地址')
  .option('--json', '以 JSON 输出');
async function readOptional(path: string) {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}
async function settings() {
  const raw = await readOptional(configFile);
  const config = raw ? (JSON.parse(raw) as { server?: string }) : {};
  const base =
    program.opts().server || process.env.VSPACE_SERVER || config.server || 'http://localhost:8787';
  const url = new URL(base);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '')
  )
    throw new Error('服务地址必须是无凭证的 HTTP(S) origin');
  const token = (await readOptional(tokenFile))?.match(/^VSPACE_TOKEN=([A-Za-z0-9_-]+)$/m)?.[1];
  return { base: url.origin, token, savedServer: config.server };
}
async function request(
  path: string,
  method = 'GET',
  body?: unknown,
  authenticated = true,
  form = false,
) {
  const { base, token, savedServer } = await settings();
  if (authenticated && !token) throw new Error('尚未登录，请先运行 vspace login');
  if (authenticated && savedServer !== base)
    throw new Error('当前服务地址与登录时不同，请先重新登录');
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(authenticated
        ? { authorization: `Bearer ${token}`, 'x-vspace-agent': 'vspace-cli' }
        : {}),
      ...(body !== undefined
        ? { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }
        : {}),
    },
    ...(body !== undefined
      ? {
          body: form
            ? new URLSearchParams(body as Record<string, string>).toString()
            : JSON.stringify(body),
        }
      : {}),
  });
  const result: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof result.error === 'string' ? result.error : result.error?.message;
    throw new Error(message || `HTTP ${response.status}`);
  }
  return result;
}
function output(value: unknown) {
  console.log(JSON.stringify(value ?? null, null, program.opts().json ? 0 : 2));
}
function parseObject(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  const v: unknown = JSON.parse(text);
  if (!v || Array.isArray(v) || typeof v !== 'object') throw new Error('--data 必须是 JSON 对象');
  return v as Record<string, unknown>;
}
function query(values: string[] = []) {
  const params = new URLSearchParams();
  for (const value of values) {
    const i = value.indexOf('=');
    if (i < 1) throw new Error('--filter 格式为 字段=值');
    params.append(value.slice(0, i), value.slice(i + 1));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}
const collect = (value: string, previous: string[]) => [...previous, value];
function readFilters(cmd: Command) {
  return cmd.option('-f, --filter <key=value>', '筛选条件，可重复', collect, []);
}
function withData(cmd: Command) {
  return cmd.requiredOption('-d, --data <json>', '请求字段，JSON 对象');
}
function action(fn: (...args: any[]) => Promise<unknown>) {
  return async (...args: any[]) => {
    output(await fn(...args));
  };
}
program
  .command('login')
  .description('使用设备码登录并保存服务地址')
  .action(async () => {
    const { base } = await settings();
    const device = await request('/auth/device/code', 'POST', {}, false);
    console.error(
      `请在浏览器打开 ${device.verification_uri_complete || device.verification_uri} 并确认登录；设备码：${device.user_code}`,
    );
    const deadline = Date.now() + device.expires_in * 1000;
    let interval = Math.max(1, Number(device.interval) || 5) * 1000;
    while (Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(interval, Math.max(0, deadline - Date.now()))),
      );
      if (Date.now() >= deadline) break;
      try {
        const result = await request(
          '/auth/device/token',
          'POST',
          { device_code: device.device_code },
          false,
          true,
        );
        if (!/^[A-Za-z0-9_-]+$/.test(result.access_token || ''))
          throw new Error('服务返回了无效令牌');
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(tokenFile, `VSPACE_TOKEN=${result.access_token}\n`, { mode: 0o600 });
        await chmod(tokenFile, 0o600);
        await writeFile(configFile, JSON.stringify({ server: base }, null, 2) + '\n', {
          mode: 0o600,
        });
        output({ ok: true, server: base });
        return;
      } catch (e) {
        if (e instanceof Error && e.message === 'authorization_pending') continue;
        if (e instanceof Error && e.message === 'slow_down') {
          interval += 5000;
          continue;
        }
        throw e;
      }
    }
    throw new Error('设备码已过期，请重新登录');
  });
program
  .command('logout')
  .description('吊销当前令牌并退出')
  .action(
    action(async () => {
      await request('/auth/token/revoke-self', 'POST');
      await unlink(tokenFile);
      return { ok: true };
    }),
  );
program
  .command('whoami')
  .description('查看当前身份')
  .action(action(() => request('/auth/me')));
for (const [group, kind] of [
  ['topics', 'topic'],
  ['reqs', 'requirement'],
  ['tasks', 'task'],
  ['ideas', 'idea'],
] as const) {
  const c = program.command(group).description(`操作 ${kind}`);
  readFilters(c.command('list')).action(
    action((opts) => request(`/api/${kind}${query(opts.filter)}`)),
  );
  c.command('get')
    .argument('<id>')
    .action(action((id) => request(`/api/${kind}/${encodeURIComponent(id)}`)));
  withData(c.command('create')).action(
    action((opts) => request(`/api/${kind}`, 'POST', parseObject(opts.data))),
  );
  withData(c.command('update').argument('<id>')).action(
    action((id, opts) =>
      request(`/api/${kind}/${encodeURIComponent(id)}`, 'PATCH', parseObject(opts.data)),
    ),
  );
  if (kind === 'idea')
    withData(c.command('convert').argument('<id>')).action(
      action((id, opts) =>
        request(`/api/ideas/${encodeURIComponent(id)}/convert`, 'POST', parseObject(opts.data)),
      ),
    );
}
const tags = program.command('tags');
tags.command('list').action(action(() => request('/api/tags')));
withData(tags.command('create')).action(
  action((opts) => request('/api/tags', 'POST', parseObject(opts.data))),
);
withData(tags.command('update').argument('<id>')).action(
  action((id, opts) =>
    request(`/api/tags/${encodeURIComponent(id)}`, 'PATCH', parseObject(opts.data)),
  ),
);
tags
  .command('merge')
  .argument('<id>')
  .argument('<intoId>')
  .action(
    action((id, intoId) =>
      request(`/api/tags/${encodeURIComponent(id)}/merge`, 'POST', { intoId }),
    ),
  );
tags
  .command('history')
  .argument('<id>')
  .action(action((id) => request(`/api/tags/${encodeURIComponent(id)}/history`)));
tags
  .command('find')
  .argument('<ids...>')
  .action(action((ids) => request('/api/by-tags' + query(ids.map((id: string) => `tag=${id}`)))));
tags
  .command('set')
  .argument('<nodeId>')
  .argument('<tagId>')
  .option('--remove')
  .action(
    action((id, tagId, opts) =>
      request(`/api/nodes/${encodeURIComponent(id)}/tags`, 'POST', { tagId, active: !opts.remove }),
    ),
  );
const comment = program.command('comment');
withData(comment.command('add')).action(
  action((opts) => request('/api/comments', 'POST', parseObject(opts.data))),
);
comment
  .command('edit')
  .argument('<id>')
  .argument('<content>')
  .action(
    action((id, content) =>
      request(`/api/comments/${encodeURIComponent(id)}`, 'PATCH', { content }),
    ),
  );
for (const operation of ['thread', 'versions', 'retract'] as const)
  comment
    .command(operation)
    .argument('<id>')
    .action(
      action((id) =>
        request(
          `/api/comments/${encodeURIComponent(id)}/${operation}`,
          operation === 'retract' ? 'POST' : 'GET',
        ),
      ),
    );
withData(comment.command('decision').argument('<id>')).action(
  action((id, opts) =>
    request(`/api/comments/${encodeURIComponent(id)}/decision`, 'POST', parseObject(opts.data)),
  ),
);
comment
  .command('resolve')
  .argument('<id>')
  .option('--undo')
  .action(
    action((id, opts) =>
      request(`/api/comments/${encodeURIComponent(id)}/resolve`, 'POST', { resolved: !opts.undo }),
    ),
  );
for (const op of ['link', 'unlink'] as const)
  program
    .command(op)
    .argument('<leftId>')
    .argument('<rightId>')
    .action(
      action((leftId, rightId) =>
        request('/api/links', 'POST', { leftId, rightId, active: op === 'link' }),
      ),
    );
readFilters(program.command('decisions')).action(
  action((opts) => request('/api/decisions' + query(opts.filter))),
);
program
  .command('history')
  .argument('<id>')
  .option('--field <field>')
  .action(
    action((id, opts) =>
      request(
        `/api/nodes/${encodeURIComponent(id)}/history` +
          query(opts.field ? [`field=${opts.field}`] : []),
      ),
    ),
  );
program
  .command('my')
  .option('--include-closed')
  .action(action((opts) => request('/api/my' + (opts.includeClosed ? '?includeClosed=true' : ''))));
program.command('dashboard').action(action(() => request('/api/dashboard')));
program
  .command('search')
  .argument('<query>')
  .action(action((q) => request('/api/search' + query([`q=${q}`]))));
try {
  await program.parseAsync();
} catch (e) {
  console.error(e instanceof Error ? e.message : '请求失败');
  process.exitCode = 1;
}
