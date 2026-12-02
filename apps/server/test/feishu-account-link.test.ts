import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '@vspace/core/testing';
import { loadConfig } from '../src/config.ts';
import { createApp } from '../src/app.ts';
import { buildKntechConfig } from '../src/auth/kntech.ts';
import { hmac, randomToken, sha256 } from '../src/auth/crypto.ts';
import { issueApiToken } from '../src/auth/session.ts';
import { FeishuAdapter } from '../src/im/feishu.ts';
import type { ImProfile } from '../src/im/adapter.ts';

const origin = 'https://vspace.knoffice.tech';
const env = { PUBLIC_URL: origin, FEISHU_APP_ID: 'cli_vspace', FEISHU_APP_SECRET: 'test-only', FEISHU_TENANT_KEY: 'tenant-test', VSPACE_FEISHU_LOGIN_PILOT_APP_ID: 'cli_vspace' };
const pinnedAddress = 'pinned@corp.example';
const kntech = buildKntechConfig('prod', { emailDomains: ['corp.example'], members: [{ imUserId: 'ou_old_app', emailSha256: sha256(pinnedAddress) }] });
const config = { ...loadConfig(env), kntech };
const im = new FeishuAdapter(config.feishu!);
let db: Awaited<ReturnType<typeof createTestDb>>;
let app: ReturnType<typeof createApp>;
let owner: string, other: string, pinned: string;
const profile: ImProfile = { imUserId: 'ou_vspace_tester', name: 'member', tenantKey: env.FEISHU_TENANT_KEY, email: null, avatarUrl: null };
beforeAll(async () => {
  db = await createTestDb();
  const make = async (imUserId: string) => (await db.user.create({ data: { imUserId, name: 'member' } })).id;
  owner = await make(kntech.accountPrefix + 'a');
  other = await make(kntech.accountPrefix + 'b');
  pinned = await make('ou_old_app');
  app = createApp({ config, db, im });
});
afterAll(async () => { await db?.$disconnect(); });
afterEach(() => vi.restoreAllMocks());

async function session(userId: string) {
  const token = randomToken();
  await db.session.create({ data: { id: hmac(config.sessionSecret, token), userId, expiresAt: new Date(Date.now() + 3600_000) } });
  return 'vspace_session=' + token;
}
const post = (cookie: string, site = origin) => ({ method: 'POST', headers: { origin: site, cookie } });
async function begin(cookie: string, instance = app) {
  const res = await instance.request('/auth/feishu/link', post(cookie));
  expect(res.status).toBe(303);
  const dest = new URL(res.headers.get('location')!);
  expect(dest.searchParams.get('target_tenant')).toBe(env.FEISHU_TENANT_KEY);
  const state = dest.searchParams.get('state')!;
  expect(state).not.toContain(cookie.split('=')[1]);
  return { state, cookie: res.headers.get('set-cookie')!.split(';')[0]! };
}
function finish(cookie: string, challenge: { state: string; cookie: string }, instance = app) {
  return instance.request('/auth/feishu/callback?code=mock&state=' + challenge.state, { headers: { cookie: cookie + '; ' + challenge.cookie } });
}

it('requires the exact VSpace app and tenant, keeps central login and preserves the issuer return URL', async () => {
  expect(() => loadConfig({ ...env, FEISHU_APP_ID: 'cli_other' })).toThrow('试点');
  expect(() => loadConfig({ ...env, FEISHU_TENANT_KEY: '' })).toThrow('试点');
  expect(await (await app.request('/api/auth/options')).json()).toEqual({ feishu: true, devLogin: false, kntech: true });
  const redirect = new URL((await app.request('/auth/kntech?redirect=https://other.example')).headers.get('location')!);
  expect(redirect.origin).toBe(kntech.issuer);
  expect(redirect.searchParams.get('redirect')).toBe(origin + '/login?kntech=verified');
  const disabled = createApp({ db, im, config: { ...config, pilotFeishuLogin: false } });
  const cookie = await session(owner);
  expect(await (await disabled.request('/api/me/feishu-link', { headers: { cookie } })).json()).toEqual({ available: false, linked: false });
  expect((await disabled.request('/auth/feishu/link', post(cookie))).status).toBe(404);
});

it('requires a same-origin browser session and consumes a challenge in the original session exactly once', async () => {
  const cookie = await session(owner);
  const anotherSession = await session(owner);
  const bearer = await issueApiToken({ db, im, config }, { userId: owner, kind: 'cli', clientName: 'test' });
  expect((await app.request('/auth/feishu/link', post(cookie, 'https://other.example'))).status).toBe(403);
  expect((await app.request('/auth/feishu/link', post(''))).status).toBe(403);
  expect((await app.request('/auth/feishu/link', { method: 'POST', headers: { cookie, origin, authorization: 'Bearer ' + bearer.accessToken } })).status).toBe(403);
  const challenge = await begin(cookie);
  const exchange = vi.spyOn(im, 'exchangeCode').mockResolvedValue(profile);
  expect((await finish(anotherSession, challenge)).headers.get('location')).toContain('link_session');
  expect((await finish(await session(other), challenge)).headers.get('location')).toContain('link_session');
  expect((await finish(cookie, { ...challenge, state: 'tampered' })).headers.get('location')).toContain('state');
  expect(exchange).not.toHaveBeenCalled();
  const before = await db.user.count();
  const done = await finish(cookie, challenge);
  expect(done.headers.get('location')).toBe('/settings?feishuLinked=1');
  expect(done.headers.getSetCookie().some(c => c.startsWith('vspace_session='))).toBe(false);
  expect(await db.user.count()).toBe(before);
  expect(await (await app.request('/api/me/feishu-link', { headers: { cookie } })).json()).toEqual({ available: true, linked: true });
  expect((await finish(cookie, challenge)).headers.get('location')).toContain('link_session');
  expect(exchange).toHaveBeenCalledTimes(1);
});

it('rejects another tenant, an occupied identity, contradictory roster ownership and expired challenges', async () => {
  const cookie = await session(other);
  const exchange = vi.spyOn(im, 'exchangeCode');
  const attempt = async (p: ImProfile, c = cookie) => {
    const challenge = await begin(c);
    exchange.mockResolvedValue(p);
    return (await finish(c, challenge)).headers.get('location');
  };
  expect(await attempt({ ...profile, tenantKey: 'elsewhere' })).toContain('not_member');
  expect(await attempt(profile)).toContain('identity_conflict');
  expect(await attempt({ ...profile, imUserId: 'ou_second', enterpriseEmail: pinnedAddress })).toContain('identity_conflict');
  expect(await attempt({ ...profile, imUserId: 'ou_incorrect', enterpriseEmail: 'wrong@corp.example' }, await session(pinned))).toContain('identity_conflict');
  const expired = await begin(cookie);
  await db.session.update({ where: { id: hmac(config.sessionSecret, cookie.split('=')[1]!) }, data: { feishuLinkExpiresAt: new Date(0) } });
  expect((await finish(cookie, expired)).headers.get('location')).toContain('link_session');
  expect(await db.feishuIdentity.count({ where: { userId: other } })).toBe(0);
});

it('keeps linking available for a retained old session after dedicated cutover', async () => {
  const full = createApp({ db, im, config: { ...config, dedicatedFeishuLogin: true, pilotFeishuLogin: false } });
  const cookie = await session(pinned);
  vi.spyOn(im, 'exchangeCode').mockResolvedValue({ ...profile, imUserId: 'ou_pinned_new', enterpriseEmail: pinnedAddress });
  expect((await finish(cookie, await begin(cookie, full), full)).headers.get('location')).toBe('/settings?feishuLinked=1');
  expect(await db.feishuIdentity.findFirst({ where: { userId: pinned } })).toMatchObject({ appId: env.FEISHU_APP_ID, openId: 'ou_pinned_new' });
});
