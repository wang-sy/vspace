import { Hono } from 'hono';
import { auth } from './auth.js';
import { handleMcp } from './mcp.js';
import { z, ZodError } from 'zod';
import { DomainError, Service } from '@vspace/core';
import type { Database } from '@vspace/core';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';

type Variables = { userId: string; source: string };
const clientName = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object' || !('clientName' in value)) return undefined;
  return typeof value.clientName === 'string' ? value.clientName : undefined;
};
const kinds = ['topic', 'idea', 'requirement', 'task'] as const;
type Kind = (typeof kinds)[number];
const validKind = (s: string): Kind => {
  if (!kinds.includes(s as Kind)) throw new DomainError('Invalid node kind');
  return s as Kind;
};
export function createApp(orm: Database, config: { devLogin: boolean; production: boolean }) {
  if (config.devLogin && config.production)
    throw new Error('Development login is forbidden in production');
  const app = new Hono<{ Variables: Variables }>();
  const service = new Service(orm);
  app.onError((e, c) => {
    if (e instanceof ZodError)
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: e.message, details: e.issues } },
        400,
      );
    if (e instanceof DomainError)
      return c.json({ error: { code: 'DOMAIN_ERROR', message: e.message } }, e.status as 400);
    console.error(e);
    return c.json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }, 500);
  });
  const authentication = auth(orm, config);
  app.route('/', authentication.app);
  app.all('/mcp', async (c) => {
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(authentication.base()).origin)
      return c.text('Forbidden origin', 403);
    const id = await authentication.identity(c);
    if (!id || !id.bearer)
      return c.json({ error: 'unauthorized' }, 401, {
        'WWW-Authenticate': `Bearer resource_metadata="${authentication.base()}/.well-known/oauth-protected-resource/mcp"`,
      });
    const name = String(clientName(id.record.data) || c.req.header('x-vspace-agent') || 'CLI');
    return handleMcp(c.req.raw, orm, id.userId, name);
  });
  app.use('/api/*', async (c, next) => {
    const id = await authentication.identity(c);
    if (!id) return c.json({ error: { code: 'UNAUTHENTICATED', message: 'Login required' } }, 401);
    const client = c.req.header('x-vspace-agent');
    if (client && !/^[a-zA-Z0-9._-]{1,64}$/.test(client))
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid agent client' } }, 400);
    c.set('userId', id.userId);
    c.set(
      'source',
      id.bearer ? 'agent:' + (client || String(clientName(id.record.data) || 'CLI')) : 'web',
    );
    await next();
  });
  app.get('/health', (c) => c.json({ ok: true }));
  app.get('/skill/SKILL.md', async (c) => {
    const content = await readFile(
      createRequire(import.meta.url).resolve('@vspace/skill/SKILL.md'),
      'utf8',
    );
    return c.body(content, 200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': 'attachment; filename="SKILL.md"',
    });
  });
  const actor = (c: { get(key: 'userId' | 'source'): string }) => ({
    id: c.get('userId'),
    source: c.get('source'),
  });
  app.get('/api/users', async (c) =>
    c.json(await orm.client.user.findMany({ select: { id: true, name: true, avatar: true } })),
  );
  app.get('/api/preferences', async (c) => {
    const user = await orm.client.user.findUniqueOrThrow({ where: { id: c.get('userId') } });
    return c.json({ timezone: user.timezone, notificationsEnabled: user.notificationsEnabled });
  });
  app.patch('/api/preferences', async (c) => {
    const settings = z
      .object({
        timezone: z.string().refine((value) => {
          try {
            new Intl.DateTimeFormat('en', { timeZone: value });
            return true;
          } catch {
            return false;
          }
        }, 'Invalid time zone'),
        notificationsEnabled: z.boolean(),
      })
      .strict()
      .parse(await c.req.json());
    await orm.client.user.update({ where: { id: c.get('userId') }, data: settings });
    return c.json(settings);
  });
  app.get('/api/search', async (c) => c.json(await service.search(c.req.query('q') ?? '')));
  app.get('/api/my', async (c) =>
    c.json(await service.myItems(c.get('userId'), c.req.query('includeClosed') === 'true')),
  );
  app.get('/api/dashboard', async (c) => c.json(await service.dashboard(c.get('userId'))));
  app.get('/api/tags', async (c) => c.json(await service.tags()));
  app.post('/api/tags', async (c) => c.json(await service.tag(await c.req.json(), actor(c)), 201));
  app.patch('/api/tags/:id', async (c) =>
    c.json(
      await service.updateTag(
        c.req.param('id'),
        z
          .object({
            name: z.string().min(1).optional(),
            color: z.string().optional(),
            description: z.string().optional(),
            archived: z.boolean().optional(),
          })
          .strict()
          .parse(await c.req.json()),
        actor(c),
      ),
    ),
  );
  app.get('/api/tags/:id/history', async (c) =>
    c.json(await service.tagHistory(c.req.param('id'))),
  );
  app.post('/api/tags/:id/merge', async (c) => {
    const { intoId } = z.object({ intoId: z.string() }).parse(await c.req.json());
    return c.json(await service.mergeTags(c.req.param('id'), intoId, actor(c)));
  });
  app.post('/api/nodes/:id/tags', async (c) => {
    const { tagId, active } = z
      .object({ tagId: z.string(), active: z.boolean().default(true) })
      .parse(await c.req.json());
    return c.json(await service.setTag(c.req.param('id'), tagId, active, actor(c)));
  });
  app.get('/api/by-tags', async (c) => c.json(await service.byTags(c.req.queries('tag') ?? [])));
  app.get('/api/decisions', async (c) => c.json(await service.decisions(c.req.query())));
  app.post('/api/comments', async (c) =>
    c.json(await service.addComment(await c.req.json(), actor(c)), 201),
  );
  app.get('/api/comments/:id/thread', async (c) => c.json(await service.thread(c.req.param('id'))));
  app.get('/api/comments/:id/versions', async (c) =>
    c.json(await service.commentVersions(c.req.param('id'))),
  );
  app.patch('/api/comments/:id', async (c) => {
    const { content } = z.object({ content: z.string().min(1) }).parse(await c.req.json());
    return c.json(await service.editComment(c.req.param('id'), actor(c), content));
  });
  app.post('/api/comments/:id/retract', async (c) =>
    c.json(await service.editComment(c.req.param('id'), actor(c))),
  );
  app.post('/api/comments/:id/decision', async (c) =>
    c.json(
      await service.markDecision(
        c.req.param('id'),
        actor(c),
        z
          .object({
            decision: z.boolean().optional(),
            supersededBy: z.string().optional(),
            decisionAt: z.string().datetime().optional(),
            decisionBy: z.array(z.string()).optional(),
          })
          .parse(await c.req.json()),
      ),
    ),
  );
  app.post('/api/comments/:id/resolve', async (c) => {
    const { resolved } = z.object({ resolved: z.boolean() }).parse(await c.req.json());
    return c.json(await service.resolveComment(c.req.param('id'), resolved, actor(c)));
  });
  app.post('/api/links', async (c) => {
    const { leftId, rightId, active } = z
      .object({ leftId: z.string(), rightId: z.string(), active: z.boolean().default(true) })
      .parse(await c.req.json());
    return c.json(await service.link(leftId, rightId, actor(c), active));
  });
  app.post('/api/ideas/:id/convert', async (c) =>
    c.json(await service.convertIdea(c.req.param('id'), await c.req.json(), actor(c)), 201),
  );
  app.get('/api/nodes/:id/history', async (c) =>
    c.json(await service.history(c.req.param('id'), c.req.query('field'))),
  );
  app.get('/api/:kind', async (c) =>
    c.json(await service.list(validKind(c.req.param('kind')), c.req.query())),
  );
  app.get('/api/:kind/:id', async (c) =>
    c.json(await service.get(validKind(c.req.param('kind')), c.req.param('id'))),
  );
  app.post('/api/:kind', async (c) =>
    c.json(
      await service.create(validKind(c.req.param('kind')), await c.req.json(), {
        id: c.get('userId'),
        source: c.get('source'),
      }),
      201,
    ),
  );
  app.patch('/api/:kind/:id', async (c) =>
    c.json(
      await service.update(validKind(c.req.param('kind')), c.req.param('id'), await c.req.json(), {
        id: c.get('userId'),
        source: c.get('source'),
      }),
    ),
  );
  app.get('*', async (c) => {
    const path = c.req.path;
    if (
      path.startsWith('/api/') ||
      path.startsWith('/auth/') ||
      path.startsWith('/oauth/') ||
      path.startsWith('/.well-known/') ||
      path.startsWith('/skill/')
    )
      return c.notFound();
    const root = resolve(
      process.cwd(),
      process.cwd().endsWith('/apps/server') ? '../web/dist' : 'apps/web/dist',
    );
    const requested = path.startsWith('/assets/') ? path.slice(1) : 'index.html';
    const file = resolve(root, requested);
    if (!file.startsWith(root + '/')) return c.notFound();
    try {
      const content = await readFile(file);
      const types: Record<string, string> = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
      };
      return c.body(content, 200, {
        'Content-Type': types[extname(file)] || 'application/octet-stream',
      });
    } catch {
      return c.notFound();
    }
  });
  return app;
}
