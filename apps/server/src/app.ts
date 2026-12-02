import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { apiRoutes } from './api.ts';
import { authRoutes } from './auth/routes.ts';
import { authenticate } from './auth/session.ts';
import { ctxOf, HttpError, toErrorResponse, type AppEnv, type Deps } from './http.ts';
import { withLabels } from './tools.ts';
import { callTool, toolCatalog } from './tool-registry.ts';

const SERVER_PATHS = /^\/(api|mcp|auth|downloads|oauth\/(authorize|token|register)|\.well-known)(\/|$)/;

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  app.onError((error, c) => {
    const { status, code, message } = toErrorResponse(error);
    return c.json({ error: { code, message } }, status);
  });

  app.get('/healthz', (c) => c.json({ ok: true }));
  const dist = deps.config.webDist;
  if (dist) {
    // Fixed release artifacts contain only the published skill and npm CLI package.
    for (const name of ['SKILL.md', 'vspace-cli.tgz']) {
      app.get('/downloads/vspace/' + name, serveStatic({ root: dist, onFound: (_, c) => {
        c.header('Content-Disposition', 'attachment; filename="' + name + '"');
        c.header('Cache-Control', 'no-cache');
        c.header('X-Content-Type-Options', 'nosniff');
      } }));
    }
  }
  app.all('/downloads/*', c => c.notFound());
  // Old clients receive a migration path without entering web login or creating credentials.
  for (const path of [
    '/mcp', '/oauth/register', '/oauth/authorize', '/oauth/consent', '/oauth/token',
    '/api/oauth/client', '/api/oauth/decision', '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp',
  ]) {
    app.all(path, c => c.json({
      error: { code: 'mcp_retired', message: 'VSpace 的团队 Agent 已改用 CLI 和 Skill。请从设置页接入。' },
      settingsUrl: deps.config.publicUrl + '/settings',
    }, 410, { 'Cache-Control': 'no-store' }));
  }
  app.use('*', authenticate(deps));

  app.route('/', authRoutes(deps));

  // 所有业务接口先认证，避免参数解析或新路由绕过身份检查。
  app.use('/api/*', async (c, next) => {
    ctxOf(c, deps.db);
    await next();
  });

  app.get('/api/avatars/:file', async (c) => {
    const file = c.req.param('file');
    if (!/^[0-9a-f]{64}\.webp$/.test(file)) return c.notFound();
    try {
      const image = await readFile(join(deps.config.avatarDir, file));
      return c.body(new Uint8Array(image), 200, {
        'Content-Type': 'image/webp',
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return c.notFound();
      throw err;
    }
  });

  // CLI 通过同一张工具表调用全部能力。
  app.get('/api/tools', (c) => {
    ctxOf(c, deps.db);
    return c.json(toolCatalog);
  });
  app.post('/api/tools/:name', async (c) => {
    const body = await c.req.text();
    let input: unknown = {};
    if (body.length) {
      try {
        input = JSON.parse(body);
      } catch {
        throw new HttpError(400, 'invalid', '工具参数需要是有效的 JSON 对象');
      }
    }
    const result = await callTool({ ...ctxOf(c, deps.db), deps }, c.req.param('name'), input);
    return c.json(c.req.query('labels') === 'false' ? result : withLabels(result));
  });

  app.route('/api', apiRoutes(deps));
  app.all('/api/*', (c) => c.json({ error: { code: 'not_found', message: '接口不存在' } }, 404));

  if (dist && existsSync(join(dist, 'index.html'))) {
    app.use('/assets/*', serveStatic({ root: dist }));
    app.use('/favicon.svg', serveStatic({ root: dist }));
    app.get('*', async (c, next) => {
      if (SERVER_PATHS.test(c.req.path)) return next();
      return c.html(await readFile(join(dist, 'index.html'), 'utf8'));
    });
  }

  return app;
}
