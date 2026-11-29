import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Database } from '@vspace/core';
import { z } from 'zod';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const random = () => randomBytes(32).toString('base64url');
const now = () => Date.now();
const authData = z
  .object({
    tenantKey: z.string().optional(),
    next: z.string().optional(),
    redirect_uris: z.array(z.string()).optional(),
    client_name: z.string().optional(),
    redirect_uri: z.string().optional(),
    state: z.string().optional(),
    client_id: z.string().optional(),
    code_challenge: z.string().optional(),
    clientId: z.string().optional(),
    userCode: z.string().optional(),
  })
  .passthrough();
const data = (value: unknown) => {
  const result = authData.safeParse(value ?? {});
  return result.success ? result.data : {};
};
const html = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
export function auth(orm: Database, config: { devLogin: boolean; production: boolean }) {
  const app = new Hono();
  const base = () => (process.env.PUBLIC_URL || 'http://localhost:8787').replace(/\/$/, '');
  async function put(
    kind: string,
    token: string,
    userId?: string,
    extra?: object,
    lifetime = 86400,
  ) {
    await orm.client.authRecord.create({
      data: {
        id: randomUUID(),
        kind,
        tokenHash: hash(token),
        userId,
        data: extra || {},
        expiresAt: new Date(now() + lifetime * 1000),
        revoked: false,
      },
    });
  }
  async function find(kind: string, token: string) {
    return orm.client.authRecord.findFirst({
      where: { kind, tokenHash: hash(token), revoked: false, expiresAt: { gt: new Date() } },
    });
  }
  async function consume(kind: string, token: string) {
    const r = await find(kind, token);
    if (!r) return null;
    const updated = await orm.client.authRecord.updateMany({
      where: { id: r.id, revoked: false, expiresAt: { gt: new Date() } },
      data: { revoked: true },
    });
    return updated.count === 1 ? r : null;
  }
  async function identity(c: Context) {
    const bearer = c.req.header('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    const token = bearer || getCookie(c, 'vspace_session');
    if (!token) return null;
    const record = bearer
      ? (await find('access', token)) || (await find('personal', token))
      : await find('session', token);
    if (!record?.userId) return null;
    if (bearer && record.kind === 'personal') {
      await orm.client.authRecord.update({
        where: { id: record.id },
        data: { data: { ...data(record.data), lastUsedAt: new Date().toISOString() } },
      });
    }
    return { userId: record.userId, record, bearer: !!bearer };
  }
  async function session(c: Context, userId: string) {
    const token = random();
    await put('session', token, userId);
    setCookie(c, 'vspace_session', token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.production,
      path: '/',
      maxAge: 86400,
    });
  }
  app.get('/auth/dev-users', async (c) => {
    if (!config.devLogin || config.production) return c.notFound();
    return c.json(
      await orm.client.user.findMany({
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    );
  });
  app.post('/auth/dev-login', async (c) => {
    if (!config.devLogin || config.production) return c.notFound();
    const { username } = z
      .object({ username: z.string().min(1).max(100) })
      .parse(await c.req.json());
    const user =
      (await orm.client.user.findFirst({ where: { imId: `example:${username}` } })) ??
      (await orm.client.user.findFirst({ where: { name: username } })) ??
      (await orm.client.user.upsert({
        where: { imId: `dev:${username}` },
        update: {},
        create: { id: randomUUID(), imId: `dev:${username}`, name: username },
      }));
    await session(c, user.id);
    return c.json({ username });
  });
  app.get('/auth/feishu', async (c) => {
    const appId = process.env.FEISHU_APP_ID;
    if (!appId || !process.env.FEISHU_APP_SECRET) return c.text('飞书登录未配置', 503);
    const state = random();
    const next = c.req.query('next') || '/';
    if (!next.startsWith('/') || next.startsWith('//')) return c.text('Invalid return path', 400);
    await put('feishu_state', state, undefined, { next }, 600);
    setCookie(c, 'vspace_oauth_state', state, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.production,
      path: '/',
      maxAge: 600,
    });
    const u = new URL('https://open.feishu.cn/open-apis/authen/v1/authorize');
    u.search = new URLSearchParams({
      app_id: appId,
      redirect_uri: `${base()}/auth/feishu/callback`,
      state,
    }).toString();
    return c.redirect(u.toString());
  });
  app.get('/auth/feishu/callback', async (c) => {
    const state = c.req.query('state') || '';
    const cookie = getCookie(c, 'vspace_oauth_state') || '';
    if (!state || state !== cookie) return c.text('Invalid state', 400);
    const rec = await consume('feishu_state', state);
    if (!rec || !c.req.query('code')) return c.text('Invalid or expired login', 400);
    const response = await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: process.env.FEISHU_APP_ID,
        client_secret: process.env.FEISHU_APP_SECRET,
        code: c.req.query('code'),
        redirect_uri: `${base()}/auth/feishu/callback`,
      }),
    });
    const parsedToken = z
      .object({
        access_token: z.string().optional(),
        data: z.object({ access_token: z.string().optional() }).optional(),
        code: z.number().optional(),
      })
      .safeParse(await response.json().catch(() => null));
    if (!parsedToken.success) return c.text('飞书授权失败', 502);
    const token = parsedToken.data;
    const access = token.access_token || token.data?.access_token;
    if (!response.ok || token.code || !access) return c.text('飞书授权失败', 502);
    const userResponse = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
      headers: { Authorization: `Bearer ${access}` },
    });
    const parsedUser = z
      .object({
        code: z.number().optional(),
        data: z
          .object({
            open_id: z.string().optional(),
            tenant_key: z.string().optional(),
            name: z.string().optional(),
            avatar_url: z.string().optional(),
            email: z.string().optional(),
          })
          .optional(),
      })
      .safeParse(await userResponse.json().catch(() => null));
    if (!parsedUser.success) return c.text('无法获取飞书用户身份', 502);
    const result = parsedUser.data;
    const info = result.data;
    if (!userResponse.ok || result.code || !info?.open_id || !info?.tenant_key)
      return c.text('无法获取飞书用户身份', 502);
    let tenant = process.env.FEISHU_TENANT_KEY;
    if (!tenant) {
      // Persist the initial tenant as a unique record; simultaneous first logins cannot override it.
      const key = 'vspace-team-tenant';
      const existing = await orm.client.authRecord.upsert({
        where: { id: key },
        update: {},
        create: {
          id: key,
          kind: 'tenant',
          tokenHash: hash(info.tenant_key),
          data: { tenantKey: info.tenant_key },
          expiresAt: new Date('9999-12-31T00:00:00Z'),
          revoked: false,
        },
      });
      tenant = data(existing.data).tenantKey;
    }
    if (info.tenant_key !== tenant) return c.text('非团队成员', 403);
    const user = await orm.client.user.upsert({
      where: { imId: info.open_id },
      create: {
        id: randomUUID(),
        imId: info.open_id,
        name: info.name || info.open_id,
        avatar: info.avatar_url,
        email: info.email,
      },
      update: { name: info.name || info.open_id, avatar: info.avatar_url, email: info.email },
    });
    await session(c, user.id);
    return c.redirect(data(rec.data).next || '/');
  });
  app.post('/auth/logout', async (c) => {
    const id = await identity(c);
    if (id && !id.bearer)
      await orm.client.authRecord.update({ where: { id: id.record.id }, data: { revoked: true } });
    setCookie(c, 'vspace_session', '', { path: '/', httpOnly: true, maxAge: 0 });
    return c.json({ ok: true });
  });
  app.get('/auth/status', async (c) => {
    const id = await identity(c);
    return c.json(id ? await orm.client.user.findUnique({ where: { id: id.userId } }) : null);
  });
  app.get('/auth/me', async (c) => {
    const id = await identity(c);
    if (!id) return c.json({ error: 'unauthorized' }, 401);
    return c.json(await orm.client.user.findUnique({ where: { id: id.userId } }));
  });
  app.post('/auth/token/revoke-self', async (c) => {
    const id = await identity(c);
    if (!id || !id.bearer || id.record.kind !== 'personal')
      return c.json({ error: 'personal token required' }, 401);
    await orm.client.authRecord.update({ where: { id: id.record.id }, data: { revoked: true } });
    return c.json({ ok: true });
  });
  app.get('/api/tokens', async (c) => {
    const id = await identity(c);
    if (!id) return c.json({ error: 'unauthorized' }, 401);
    const rows = await orm.client.authRecord.findMany({
      where: { kind: 'personal', userId: id.userId },
      select: { id: true, data: true, expiresAt: true, revoked: true },
    });
    return c.json(rows);
  });
  app.post('/api/tokens', async (c) => {
    const id = await identity(c);
    if (!id || id.bearer) return c.json({ error: 'session required' }, 401);
    const { name } = z.object({ name: z.string().min(1).max(100) }).parse(await c.req.json());
    const token = random();
    await put(
      'personal',
      token,
      id.userId,
      { name, createdAt: new Date().toISOString() },
      31536000,
    );
    return c.json({ token }, 201);
  });
  app.delete('/api/tokens/:id', async (c) => {
    const id = await identity(c);
    if (!id || id.bearer) return c.json({ error: 'session required' }, 401);
    const r = await orm.client.authRecord.updateMany({
      where: { id: c.req.param('id'), kind: 'personal', userId: id.userId },
      data: { revoked: true },
    });
    return c.json({ ok: !!r.count });
  });
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: base(),
      authorization_endpoint: `${base()}/oauth/authorize`,
      token_endpoint: `${base()}/oauth/token`,
      registration_endpoint: `${base()}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    }),
  );
  app.get('/.well-known/oauth-protected-resource', (c) =>
    c.json({
      resource: base() + '/mcp',
      authorization_servers: [base()],
      bearer_methods_supported: ['header'],
    }),
  );
  app.get('/.well-known/oauth-protected-resource/mcp', (c) =>
    c.json({
      resource: base() + '/mcp',
      authorization_servers: [base()],
      bearer_methods_supported: ['header'],
    }),
  );
  app.post('/oauth/register', async (c) => {
    const body = await c.req.json();
    const parsed = z
      .object({
        client_name: z.string().min(1).max(100),
        redirect_uris: z.array(z.string().url()).min(1),
        token_endpoint_auth_method: z.literal('none').optional(),
      })
      .safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_client_metadata' }, 400);
    for (const uri of parsed.data.redirect_uris) {
      const u = new URL(uri);
      if (
        u.hash ||
        u.username ||
        u.password ||
        (u.protocol !== 'https:' &&
          !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
      )
        return c.json({ error: 'invalid_redirect_uri' }, 400);
    }
    const client_id = random();
    await put('client', client_id, undefined, parsed.data, 315360000);
    return c.json(
      {
        client_id,
        client_id_issued_at: Math.floor(now() / 1000),
        ...parsed.data,
        token_endpoint_auth_method: 'none',
      },
      201,
    );
  });
  app.get('/oauth/authorize', async (c) => {
    const q = c.req.query();
    const client = await find('client', q.client_id || '');
    const d = data(client?.data);
    if (
      !client ||
      !d.redirect_uris?.includes(q.redirect_uri || '') ||
      q.response_type !== 'code' ||
      q.code_challenge_method !== 'S256' ||
      !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge || '') ||
      (q.resource && q.resource !== base() + '/mcp')
    )
      return c.text('Invalid authorization request', 400);
    const id = await identity(c);
    if (!id || id.bearer)
      return c.redirect(
        '/auth/feishu?next=' +
          encodeURIComponent(c.req.path + '?' + new URL(c.req.url).searchParams.toString()),
      );
    const request = random();
    await put('authorize_request', request, id.userId, q, 600);
    return c.html(
      `<h1>授权访问 VSpace</h1><p>${html(d.client_name || 'Agent')} 请求以你的身份访问团队内容。</p><form method="post" action="/oauth/authorize"><input type="hidden" name="request" value="${request}"><button>授权</button></form>`,
    );
  });
  app.post('/oauth/authorize', async (c) => {
    const id = await identity(c);
    if (!id || id.bearer) return c.text('Login required', 401);
    const form = await c.req.parseBody();
    const r = await consume('authorize_request', String(form.request || ''));
    if (!r || r.userId !== id.userId) return c.text('Invalid request', 400);
    const d = data(r.data);
    const code = random();
    await put('code', code, id.userId, d, 300);
    if (!d.redirect_uri) return c.text('Invalid request', 400);
    const redirect = new URL(d.redirect_uri);
    redirect.searchParams.set('code', code);
    if (d.state) redirect.searchParams.set('state', d.state);
    return c.redirect(redirect.toString());
  });
  app.post('/oauth/token', async (c) => {
    const b = await c.req.parseBody();
    const clientId = String(b.client_id || '');
    const client = await find('client', clientId);
    if (!client) return c.json({ error: 'invalid_client' }, 401);
    let r;
    if (b.grant_type === 'authorization_code') {
      r = await find('code', String(b.code || ''));
      const d = data(r?.data);
      const verifier = String(b.code_verifier || '');
      if (
        !r ||
        d.client_id !== clientId ||
        d.redirect_uri !== b.redirect_uri ||
        !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
        createHash('sha256').update(verifier).digest('base64url') !== d.code_challenge ||
        (b.resource && b.resource !== base() + '/mcp')
      )
        return c.json({ error: 'invalid_grant' }, 400);
      r = await consume('code', String(b.code));
    } else if (b.grant_type === 'refresh_token') {
      r = await find('refresh', String(b.refresh_token || ''));
      if (!r || data(r.data).clientId !== clientId) return c.json({ error: 'invalid_grant' }, 400);
      r = await consume('refresh', String(b.refresh_token));
    } else return c.json({ error: 'unsupported_grant_type' }, 400);
    if (!r?.userId) return c.json({ error: 'invalid_grant' }, 400);
    const access = random(),
      refresh = random();
    const info = { clientId, clientName: data(client.data).client_name };
    await put('access', access, r.userId, info, 3600);
    await put('refresh', refresh, r.userId, info, 2592000);
    return c.json(
      { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh },
      { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } },
    );
  });
  app.post('/auth/device/code', async (c) => {
    const code = random();
    const userCode = randomBytes(5).toString('hex').toUpperCase();
    await put('device', code, undefined, { userCode, clientName: 'CLI' }, 600);
    return c.json({
      device_code: code,
      user_code: userCode,
      verification_uri: base() + '/auth/device',
      verification_uri_complete: base() + '/auth/device?user_code=' + userCode,
      expires_in: 600,
      interval: 5,
    });
  });
  app.get('/auth/device', async (c) => {
    const id = await identity(c);
    if (!id || id.bearer)
      return c.redirect(
        '/auth/feishu?next=' + encodeURIComponent(c.req.path + new URL(c.req.url).search),
      );
    const csrf = random();
    await put('device_csrf', csrf, id.userId, {}, 600);
    return c.html(
      `<h1>设备登录</h1><form method="post"><input name="user_code" value="${html(c.req.query('user_code') || '')}"><input type="hidden" name="csrf" value="${csrf}"><button>确认登录</button></form>`,
    );
  });
  app.post('/auth/device', async (c) => {
    const id = await identity(c);
    if (!id || id.bearer) return c.text('Login required', 401);
    const b = await c.req.parseBody();
    const csrf = await consume('device_csrf', String(b.csrf || ''));
    if (!csrf || csrf.userId !== id.userId) return c.text('Invalid request', 400);
    const records = await orm.client.authRecord.findMany({
      where: { kind: 'device', revoked: false, expiresAt: { gt: new Date() } },
    });
    const r = records.find(
      (x) => data(x.data).userCode === String(b.user_code || '').toUpperCase(),
    );
    if (!r) return c.text('Invalid code', 400);
    const updated = await orm.client.authRecord.updateMany({
      where: { id: r.id, userId: null, revoked: false },
      data: { userId: id.userId },
    });
    return updated.count ? c.text('设备已授权，可返回终端。') : c.text('Code already used', 400);
  });
  app.post('/auth/device/token', async (c) => {
    const b = await c.req.parseBody();
    const code = String(b.device_code || '');
    const r = await find('device', code);
    if (!r) return c.json({ error: 'expired_token' }, 400);
    if (!r.userId) return c.json({ error: 'authorization_pending' }, 400);
    const consumed = await consume('device', code);
    if (!consumed?.userId) return c.json({ error: 'expired_token' }, 400);
    const token = random();
    await put(
      'personal',
      token,
      consumed.userId,
      { name: 'CLI', createdAt: new Date().toISOString() },
      31536000,
    );
    return c.json(
      { access_token: token, token_type: 'Bearer' },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  });
  return { app, identity, base };
}
