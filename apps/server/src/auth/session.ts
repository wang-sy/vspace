// 登录态：网页用 Cookie 会话；CLI 与 MCP 用 Bearer 访问令牌。
import type { Actor } from '@vspace/core';
import type { MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppContext, AppEnv, Deps } from '../http.ts';
import { hmac, randomToken, sha256 } from './crypto.ts';

export const SESSION_COOKIE = 'vspace_session';
const SESSION_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

export async function startSession(c: AppContext, deps: Deps, userId: string, identityExpiry?: Date): Promise<void> {
  const token = randomToken();
  const expiresAt = new Date(Math.min(Date.now() + SESSION_DAYS * DAY, identityExpiry?.getTime() ?? Infinity));
  await deps.db.session.create({
    data: {
      id: hmac(deps.config.sessionSecret, token),
      userId,
      expiresAt,
    },
  });
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: deps.config.publicUrl.startsWith('https://'),
    path: '/',
    maxAge: Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
  });
}

export async function endSession(c: AppContext, deps: Deps): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await deps.db.session.deleteMany({ where: { id: hmac(deps.config.sessionSecret, token) } });
  }
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

export interface IssuedToken {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

/** 签发个人访问令牌。CLI 令牌长期有效；MCP 令牌有效期较短，可用刷新令牌续期。 */
export async function issueApiToken(
  deps: Deps,
  options: { userId: string; kind: 'cli' | 'mcp'; clientName: string },
): Promise<IssuedToken> {
  const accessToken = `vs_${randomToken()}`;
  const refreshToken = options.kind === 'mcp' ? `vsr_${randomToken()}` : null;
  const expiresAt = options.kind === 'mcp' ? new Date(Date.now() + 7 * DAY) : null;
  await deps.db.apiToken.create({
    data: {
      userId: options.userId,
      kind: options.kind,
      clientName: options.clientName,
      tokenHash: sha256(accessToken),
      refreshTokenHash: refreshToken ? sha256(refreshToken) : null,
      expiresAt,
    },
  });
  return { accessToken, refreshToken, expiresAt };
}

/** 刷新令牌换新：旧的访问令牌和刷新令牌同时失效。 */
export async function rotateApiToken(deps: Deps, refreshToken: string): Promise<IssuedToken | null> {
  const row = await deps.db.apiToken.findUnique({ where: { refreshTokenHash: sha256(refreshToken) } });
  if (!row || row.revokedAt) return null;
  const accessToken = `vs_${randomToken()}`;
  const nextRefresh = `vsr_${randomToken()}`;
  const expiresAt = new Date(Date.now() + 7 * DAY);
  await deps.db.apiToken.update({
    where: { id: row.id },
    data: { tokenHash: sha256(accessToken), refreshTokenHash: sha256(nextRefresh), expiresAt },
  });
  return { accessToken, refreshToken: nextRefresh, expiresAt };
}

function memberScope(deps: Deps) {
  const kntech = deps.config.kntech;
  const feishu = (deps.config.dedicatedFeishuLogin || deps.config.pilotFeishuLogin) && deps.config.feishu;
  const legacy = kntech ? [
    { imUserId: { startsWith: kntech.accountPrefix } },
    { imUserId: { in: kntech.members.map(m => m.imUserId) } },
  ] : [];
  if (feishu) {
    return { user: { OR: [...legacy, { feishuIdentities: { some: { appId: feishu.appId, tenantKey: feishu.tenantKey } } }] } };
  }
  return kntech ? { user: { OR: legacy } } : {};
}

async function actorFromBearer(deps: Deps, token: string): Promise<Actor | null> {
  const row = await deps.db.apiToken.findUnique({ where: { tokenHash: sha256(token), ...memberScope(deps) } });
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date())) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 5 * 60 * 1000) {
    await deps.db.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
  }
  return {
    userId: row.userId, via: 'agent', clientName: row.clientName,
    ...(row.id === deps.config.historyImportTokenId ? { historicalImport: true } : {}),
  };
}

async function actorFromSession(deps: Deps, token: string): Promise<Actor | null> {
  const session = await deps.db.session.findUnique({
    where: { id: hmac(deps.config.sessionSecret, token), ...memberScope(deps) },
  });
  if (!session || session.expiresAt < new Date()) return null;
  return { userId: session.userId, via: 'web', clientName: null };
}

/** 识别当前请求的用户；未登录时 actor 为 null，由具体路由决定是否拒绝。 */
export function authenticate(deps: Deps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let actor: Actor | null = null;
    const header = c.req.header('authorization');
    if (header?.toLowerCase().startsWith('bearer ')) {
      actor = await actorFromBearer(deps, header.slice(7).trim());
    } else {
      const token = getCookie(c, SESSION_COOKIE);
      if (token) actor = await actorFromSession(deps, token);
    }
    c.set('actor', actor);
    await next();
  };
}
