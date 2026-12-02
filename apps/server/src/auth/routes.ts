// 登录、退出、设备码（CLI）与个人令牌管理。
import { getMe, upsertUser } from '@vspace/core';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { HttpError, requireActor, type AppContext, type AppEnv, type Deps } from '../http.ts';
import { hmac, randomToken, sha256, userCode } from './crypto.ts';
import { verifyKntechMember } from './kntech.ts';
import { consumeFeishuJoinTicket, issueFeishuJoinTicket, FEISHU_JOIN_TTL_SECONDS } from './feishu-join.ts';
import { feishuUnionHash, finishAccountLink, invalidLink, signInWithFeishu, signInWithNativeFeishu } from './feishu-identity.ts';
import { endSession, issueApiToken, SESSION_COOKIE, startSession } from './session.ts';

import { safeNext } from './next.ts';
export { safeNext } from './next.ts';

const STATE_COOKIE = 'vspace_oauth_state';
const DEVICE_TTL_SECONDS = 600;

export function authRoutes(deps: Deps) {
  const app = new Hono<AppEnv>();

  const dedicated = deps.config.dedicatedFeishuLogin;
  const scoped = dedicated || deps.config.pilotFeishuLogin;
  const linkApp = scoped && deps.im.canLogin && deps.config.feishu?.tenantKey ? deps.config.feishu : null;
  const kntech = dedicated ? null : deps.config.kntech;
  const feishu = (!kntech || !!linkApp) && deps.im.canLogin;
  const devLogin = !kntech && !scoped && deps.config.devLogin;
  app.get('/api/auth/options', (c) =>
    c.json({ feishu, devLogin, kntech: !!kntech }),
  );

  app.get('/auth/kntech', c => {
    if (!kntech) throw new HttpError(404, 'not_found', '未配置企业登录');
    const issuerLogin = new URL('/login', kntech.issuer);
    issuerLogin.searchParams.set('redirect', new URL('/login?kntech=verified', deps.config.publicUrl).href);
    return c.redirect(issuerLogin.href);
  });

  app.post('/auth/kntech', async (c) => {
    if (!kntech) throw new HttpError(404, 'not_found', '未配置企业登录');
    if (c.req.header('origin') !== new URL(deps.config.publicUrl).origin) throw new HttpError(403, 'origin', '请从当前工作区登录。');
    const member = await verifyKntechMember(kntech, getCookie(c, kntech.cookie));
    const user = await deps.db.$transaction(async tx => {
      const subject = await tx.user.findUnique({ where: { imUserId: member.imUserId }, select: { id: true } });
      const legacyUnionIdHash = feishuUnionHash(member.providerUserId);
      const proof = { legacyEmailHash: member.emailSha256, legacyUnionIdHash };
      const matches = await tx.user.findMany({
        where: { OR: [...(member.emailSha256 ? [{ legacyEmailHash: member.emailSha256 }] : []),
          ...(legacyUnionIdHash ? [{ legacyUnionIdHash }] : [])] }, select: { id: true, imUserId: true }, take: 2,
      });
      const owner = matches[0];
      if (matches.length > 1 || (owner && subject && owner.id !== subject.id)) {
        throw new HttpError(409, 'identity_conflict', '企业身份与现有账号的关联不一致。');
      }
      if (owner && !subject) {
        if (!linkApp || !owner.imUserId.startsWith('feishu:' + linkApp.appId + ':')) {
          throw new HttpError(409, 'identity_conflict', '企业身份与现有账号的关联不一致。');
        }
        return owner;
      }
      return tx.user.upsert({
        where: { imUserId: member.imUserId },
        create: { imUserId: member.imUserId, name: member.name, ...proof },
        update: proof, select: { id: true },
      });
    });
    await startSession(c, deps, user.id, member.expires);
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true });
  });

  // ---------- 飞书登录 ----------

  function beginFeishu(c: AppContext, state = randomToken(16), next = safeNext(c.req.query('next'))) {
    if (!feishu) return c.redirect('/login?error=feishu_unavailable');
    setCookie(c, STATE_COOKIE, `${state}|${next}`, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 600,
      secure: deps.config.publicUrl.startsWith('https://'),
    });
    return c.redirect(deps.im.authorizeUrl(`${deps.config.publicUrl}/auth/feishu/callback`, state, scoped), c.req.method === 'POST' ? 303 : 302);
  }
  app.get('/auth/feishu', c => beginFeishu(c));
  app.post('/auth/feishu/join', async c => {
    if (!linkApp || c.req.header('origin') !== new URL(deps.config.publicUrl).origin) {
      throw new HttpError(403, 'origin', '请从当前工作区确认加入。');
    }
    const ticket = await consumeFeishuJoinTicket(deps.db, linkApp, getCookie(c, STATE_COOKIE)).catch(error => {
      if (error instanceof HttpError && error.code === 'join_expired' && c.req.header('accept')?.includes('text/html')) return null;
      throw error;
    });
    if (!ticket) return c.redirect('/login?error=join_expired', 303);
    const { profile, next } = ticket;
    deleteCookie(c, STATE_COOKIE, { path: '/' });
    const userId = await signInWithFeishu(deps.db, linkApp, profile, deps.config.kntech, undefined,
      deps.im.lookupOpenIdsByEmail?.bind(deps.im), true);
    await startSession(c, deps, userId);
    return c.redirect(safeNext(next), 303);
  });

  function linkChallenge(c: AppContext, state: string) {
    const actor = c.get('actor');
    const token = getCookie(c, SESSION_COOKIE);
    if (!linkApp || !token || actor?.via !== 'web') throw invalidLink();
    return {
      id: hmac(deps.config.sessionSecret, token), userId: actor.userId,
      feishuLinkHash: sha256(JSON.stringify([state, actor.userId, linkApp.appId, linkApp.tenantKey])),
    };
  }

  app.get('/api/me/feishu-link', async c => {
    const actor = requireActor(c);
    const row = linkApp && await deps.db.feishuIdentity.findFirst({
      where: { appId: linkApp.appId, tenantKey: linkApp.tenantKey, userId: actor.userId }, select: { userId: true },
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ available: !!linkApp && actor.via === 'web', linked: !!row });
  });

  async function beginLink(c: AppContext, fromLogin: boolean) {
    if (!linkApp) throw new HttpError(404, 'feishu_unavailable', '请先配置 VSpace 专属飞书应用');
    if (c.req.header('origin') !== new URL(deps.config.publicUrl).origin) throw new HttpError(403, 'origin', '请从当前工作区设置发起关联。');
    const state = (fromLogin ? 'migrate.' : 'link.') + randomToken(32);
    const { id, userId, feishuLinkHash } = linkChallenge(c, state);
    const now = Date.now();
    const started = await deps.db.session.updateMany({
      where: { id, userId, expiresAt: { gt: new Date(now) } },
      data: { feishuLinkHash, feishuLinkExpiresAt: new Date(now + 600_000) },
    });
    if (started.count !== 1) throw invalidLink();
    return beginFeishu(c, state, fromLogin ? safeNext(c.req.query('next')) : '/settings');
  }
  app.post('/auth/feishu/link', c => beginLink(c, false));
  app.post('/auth/feishu/login', c => {
    if (c.req.header('origin') !== new URL(deps.config.publicUrl).origin) throw new HttpError(403, 'origin', '请从当前工作区登录。');
    return linkApp && c.get('actor')?.via === 'web' ? beginLink(c, true) : beginFeishu(c);
  });

  app.get('/auth/feishu/callback', async (c) => {
    if (!feishu) return c.redirect('/login?error=feishu_unavailable');
    const saved = getCookie(c, STATE_COOKIE) ?? '';
    deleteCookie(c, STATE_COOKIE, { path: '/' });
    const separator = saved.indexOf('|');
    const state = separator < 0 ? '' : saved.slice(0, separator);
    const next = saved.slice(separator + 1);
    const linking = state.startsWith('link.');
    const failed = (code: string) => linking
      ? c.redirect('/settings?' + new URLSearchParams({ feishuError: code }))
      : c.redirect('/login?' + new URLSearchParams({ error: code, next: safeNext(next) }));
    const code = c.req.query('code');
    if (!code || !state || c.req.query('state') !== state) {
      return failed('state');
    }
    try {
      const legacy = deps.config.kntech;
      const challenge = linking || state.startsWith('migrate.') ? linkChallenge(c, state) : null;
      if (challenge) {
        const now = new Date();
        const valid = await deps.db.session.findFirst({
          where: { ...challenge, expiresAt: { gt: now }, feishuLinkExpiresAt: { gt: now } }, select: { id: true },
        });
        if (!valid) throw invalidLink();
      }
      const profile = await deps.im.exchangeCode(code, `${deps.config.publicUrl}/auth/feishu/callback`);
      if (!deps.im.isTeamMember(profile)) return failed('not_member');
      if (challenge && linkApp) {
        const userId = await finishAccountLink(deps.db, linkApp, profile, challenge, legacy, deps.im.lookupOpenIdsByEmail?.bind(deps.im));
        if (linking) return c.redirect('/settings?feishuLinked=1');
        await startSession(c, deps, userId);
        return c.redirect(safeNext(next));
      }
      let userId: string;
      if (scoped && deps.config.feishu) {
        try {
          userId = await signInWithFeishu(deps.db, deps.config.feishu, profile, legacy, legacy ? getCookie(c, legacy.cookie) : undefined,
            deps.im.lookupOpenIdsByEmail?.bind(deps.im));
        } catch (error) {
          if (!(error instanceof HttpError) || error.code !== 'identity_unlinked') throw error;
          const ticket = await issueFeishuJoinTicket(deps.db, deps.config.feishu, profile, safeNext(next));
          setCookie(c, STATE_COOKIE, ticket, {
            httpOnly: true, sameSite: 'Lax', secure: deps.config.publicUrl.startsWith('https://'), path: '/', maxAge: FEISHU_JOIN_TTL_SECONDS,
          });
          return failed(error.code);
        }
      } else if (deps.config.feishu) {
        userId = await signInWithNativeFeishu(deps.db, deps.config.feishu.appId, profile);
      } else {
        userId = (await upsertUser(deps.db, profile)).id;
      }
      await startSession(c, deps, userId);
      return c.redirect(safeNext(next));
    } catch (error) {
      return failed(error instanceof HttpError ? error.code : 'feishu_failed');
    }
  });

  // ---------- 开发登录 ----------

  app.post('/auth/dev-login', async (c) => {
    if (!devLogin) throw new HttpError(404, 'not_found', '未开启开发登录');
    const body = z
      .object({ username: z.string().trim().min(1).max(40) })
      .parse(await c.req.json().catch(() => ({})));
    const imUserId = `dev_${body.username}`;
    const user = await deps.db.user.upsert({
      where: { imUserId },
      create: { imUserId, name: body.username },
      update: {},
    });
    await startSession(c, deps, user.id);
    return c.json(await getMe({ db: deps.db, actor: { userId: user.id, via: 'web', clientName: null } }));
  });

  app.post('/auth/logout', async (c) => {
    await endSession(c, deps);
    return c.json({ ok: true });
  });

  // ---------- 设备码登录（CLI） ----------

  app.post('/api/device/code', async (c) => {
    const body = z
      .object({ clientName: z.string().trim().min(1).max(60).default('vspace CLI') })
      .parse(await c.req.json().catch(() => ({})));
    const deviceCode = randomToken();
    const code = userCode();
    await deps.db.deviceCode.create({
      data: {
        deviceCodeHash: sha256(deviceCode),
        userCode: code,
        clientName: body.clientName,
        status: 'pending',
        expiresAt: new Date(Date.now() + DEVICE_TTL_SECONDS * 1000),
      },
    });
    return c.json({
      deviceCode,
      userCode: code,
      verificationUri: `${deps.config.publicUrl}/device`,
      verificationUriComplete: `${deps.config.publicUrl}/device?code=${code}`,
      expiresIn: DEVICE_TTL_SECONDS,
      interval: 3,
    });
  });

  app.post('/api/device/token', async (c) => {
    const body = z.object({ deviceCode: z.string().min(1) }).parse(await c.req.json().catch(() => ({})));
    const row = await deps.db.deviceCode.findUnique({ where: { deviceCodeHash: sha256(body.deviceCode) } });
    if (!row) return c.json({ error: 'invalid_grant', message: '登录码无效' }, 400);
    if (row.expiresAt < new Date() && row.status === 'pending') {
      return c.json({ error: 'expired_token', message: '登录码已过期，请重新登录' }, 400);
    }
    if (row.status === 'denied') return c.json({ error: 'access_denied', message: '已拒绝授权' }, 400);
    if (row.status === 'consumed') return c.json({ error: 'invalid_grant', message: '登录码已使用' }, 400);
    if (row.status !== 'approved' || !row.userId) {
      return c.json({ error: 'authorization_pending', message: '等待在网页上确认' }, 400);
    }
    const updated = await deps.db.deviceCode.updateMany({
      where: { id: row.id, status: 'approved' },
      data: { status: 'consumed' },
    });
    if (updated.count === 0) return c.json({ error: 'invalid_grant', message: '登录码已使用' }, 400);
    const token = await issueApiToken(deps, { userId: row.userId, kind: 'cli', clientName: row.clientName });
    const me = await getMe({ db: deps.db, actor: { userId: row.userId, via: 'agent', clientName: null } });
    return c.json({ accessToken: token.accessToken, user: me });
  });

  const findPending = async (code: string) => {
    const row = await deps.db.deviceCode.findUnique({ where: { userCode: code.trim().toUpperCase() } });
    if (!row) throw new HttpError(404, 'not_found', '没有找到这个登录码');
    if (row.status !== 'pending') throw new HttpError(400, 'invalid', '这个登录码已经处理过了');
    if (row.expiresAt < new Date()) throw new HttpError(400, 'invalid', '登录码已过期，请在命令行重新登录');
    return row;
  };

  app.get('/api/device/:code', async (c) => {
    requireActor(c);
    const row = await findPending(c.req.param('code'));
    return c.json({ userCode: row.userCode, clientName: row.clientName, expiresAt: row.expiresAt.toISOString() });
  });

  app.post('/api/device/:code/:decision{approve|deny}', async (c) => {
    const actor = requireActor(c);
    if (actor.via !== 'web') throw new HttpError(403, 'forbidden', '请在网页上确认');
    const row = await findPending(c.req.param('code'));
    const approve = c.req.param('decision') === 'approve';
    await deps.db.deviceCode.update({
      where: { id: row.id },
      data: approve ? { status: 'approved', userId: actor.userId } : { status: 'denied' },
    });
    return c.json({ ok: true });
  });

  // ---------- 我的访问令牌 ----------

  app.get('/api/tokens', async (c) => {
    const actor = requireActor(c);
    const rows = await deps.db.apiToken.findMany({
      where: { userId: actor.userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return c.json(
      rows
        .filter((row) => !row.expiresAt || row.expiresAt > new Date() || row.refreshTokenHash)
        .map((row) => ({
          id: row.id,
          kind: row.kind,
          clientName: row.clientName,
          createdAt: row.createdAt.toISOString(),
          lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
          expiresAt: row.expiresAt?.toISOString() ?? null,
        })),
    );
  });

  app.delete('/api/tokens/:id', async (c) => {
    const actor = requireActor(c);
    const result = await deps.db.apiToken.updateMany({
      where: { id: c.req.param('id'), userId: actor.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new HttpError(404, 'not_found', '令牌不存在');
    return c.json({ ok: true });
  });

  return app;
}
