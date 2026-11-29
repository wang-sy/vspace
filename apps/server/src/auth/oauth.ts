// 内置 OAuth 2.1 授权服务器，供 MCP 客户端登录：
// 元数据发现、动态客户端注册、授权码 + PKCE（S256）、刷新令牌。
import { Hono } from 'hono';
import { z } from 'zod';
import { HttpError, requireActor, type AppContext, type AppEnv, type Deps } from '../http.ts';
import { pkceChallenge, randomToken, sha256 } from './crypto.ts';
import { issueApiToken, rotateApiToken, type IssuedToken } from './session.ts';

const CODE_TTL_MS = 5 * 60 * 1000;

function oauthError(c: AppContext, error: string, description: string, status: 400 | 401 = 400) {
  return c.json({ error, error_description: description }, status);
}

function tokenResponse(c: AppContext, token: IssuedToken) {
  return c.json({
    access_token: token.accessToken,
    token_type: 'Bearer',
    expires_in: token.expiresAt ? Math.floor((token.expiresAt.getTime() - Date.now()) / 1000) : undefined,
    refresh_token: token.refreshToken ?? undefined,
  });
}

async function readParams(c: AppContext): Promise<Record<string, string>> {
  const type = c.req.header('content-type') ?? '';
  if (type.includes('application/json')) {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, String(v)]));
  }
  const form = await c.req.parseBody();
  return Object.fromEntries(Object.entries(form).map(([k, v]) => [k, String(v)]));
}

const authorizeQuery = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1),
  redirect_uri: z.string().url(),
  code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.literal('S256'),
  state: z.string().optional(),
  scope: z.string().optional(),
});

export function oauthRoutes(deps: Deps) {
  const app = new Hono<AppEnv>();
  const base = deps.config.publicUrl;

  const protectedResource = (c: AppContext) =>
    c.json({
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
      resource_name: 'VSpace',
    });
  app.get('/.well-known/oauth-protected-resource', protectedResource);
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResource);

  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    }),
  );

  app.post('/oauth/register', async (c) => {
    const parsed = z
      .object({
        client_name: z.string().trim().min(1).max(100).optional(),
        redirect_uris: z.array(z.string().url()).min(1).max(10),
      })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return oauthError(c, 'invalid_client_metadata', '需要提供 redirect_uris');
    const id = `vsc_${randomToken(16)}`;
    const name = parsed.data.client_name ?? 'MCP 客户端';
    await deps.db.oAuthClient.create({
      data: { id, name, redirectUris: JSON.stringify(parsed.data.redirect_uris) },
    });
    return c.json(
      {
        client_id: id,
        client_name: name,
        redirect_uris: parsed.data.redirect_uris,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
      201,
    );
  });

  const findClient = async (clientId: string, redirectUri: string) => {
    const client = await deps.db.oAuthClient.findUnique({ where: { id: clientId } });
    if (!client) throw new HttpError(400, 'invalid_client', '未注册的客户端');
    const uris = JSON.parse(client.redirectUris) as string[];
    if (!uris.includes(redirectUri)) throw new HttpError(400, 'invalid_request', '回调地址与注册时不一致');
    return client;
  };

  // 校验参数后交给网页的授权确认页；网页负责登录和让用户确认。
  app.get('/oauth/authorize', async (c) => {
    const parsed = authorizeQuery.safeParse(c.req.query());
    if (!parsed.success) return c.text('授权请求参数不完整（需要 PKCE S256）', 400);
    await findClient(parsed.data.client_id, parsed.data.redirect_uri);
    const query = new URLSearchParams(c.req.query()).toString();
    return c.redirect(`/oauth/consent?${query}`);
  });

  app.get('/api/oauth/client', async (c) => {
    requireActor(c);
    const client = await findClient(c.req.query('client_id') ?? '', c.req.query('redirect_uri') ?? '');
    return c.json({ name: client.name, redirectUri: c.req.query('redirect_uri') });
  });

  app.post('/api/oauth/decision', async (c) => {
    const actor = requireActor(c);
    if (actor.via !== 'web') throw new HttpError(403, 'forbidden', '请在网页上确认');
    const body = authorizeQuery
      .extend({ approve: z.boolean() })
      .parse(await c.req.json().catch(() => ({})));
    await findClient(body.client_id, body.redirect_uri);
    const target = new URL(body.redirect_uri);
    if (body.state) target.searchParams.set('state', body.state);
    if (!body.approve) {
      target.searchParams.set('error', 'access_denied');
      return c.json({ redirect: target.toString() });
    }
    const code = randomToken();
    await deps.db.oAuthCode.create({
      data: {
        codeHash: sha256(code),
        clientId: body.client_id,
        userId: actor.userId,
        redirectUri: body.redirect_uri,
        codeChallenge: body.code_challenge,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    target.searchParams.set('code', code);
    return c.json({ redirect: target.toString() });
  });

  app.post('/oauth/token', async (c) => {
    const params = await readParams(c);
    if (params.grant_type === 'authorization_code') {
      const { code, code_verifier: verifier, redirect_uri: redirectUri, client_id: clientId } = params;
      if (!code || !verifier) return oauthError(c, 'invalid_request', '缺少 code 或 code_verifier');
      const row = await deps.db.oAuthCode.findUnique({ where: { codeHash: sha256(code) } });
      if (!row || row.usedAt || row.expiresAt < new Date()) {
        return oauthError(c, 'invalid_grant', '授权码无效或已过期');
      }
      if ((clientId && clientId !== row.clientId) || (redirectUri && redirectUri !== row.redirectUri)) {
        return oauthError(c, 'invalid_grant', '授权码与客户端不匹配');
      }
      if (pkceChallenge(verifier) !== row.codeChallenge) {
        return oauthError(c, 'invalid_grant', 'code_verifier 校验失败');
      }
      const used = await deps.db.oAuthCode.updateMany({
        where: { codeHash: row.codeHash, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (used.count === 0) return oauthError(c, 'invalid_grant', '授权码已使用');
      const client = await deps.db.oAuthClient.findUnique({ where: { id: row.clientId } });
      const token = await issueApiToken(deps, {
        userId: row.userId,
        kind: 'mcp',
        clientName: client?.name ?? 'MCP 客户端',
      });
      return tokenResponse(c, token);
    }
    if (params.grant_type === 'refresh_token') {
      if (!params.refresh_token) return oauthError(c, 'invalid_request', '缺少 refresh_token');
      const token = await rotateApiToken(deps, params.refresh_token);
      if (!token) return oauthError(c, 'invalid_grant', '刷新令牌无效');
      return tokenResponse(c, token);
    }
    return oauthError(c, 'unsupported_grant_type', '只支持 authorization_code 和 refresh_token');
  });

  return app;
}
