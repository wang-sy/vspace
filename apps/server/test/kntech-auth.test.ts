import { createTestDb } from '@vspace/core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { buildKntechConfig } from '../src/auth/kntech.ts';
import { sha256 } from '../src/auth/crypto.ts';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter } from '../src/im/adapter.ts';

const origin = 'https://vspace.knoffice.tech';
const config = loadConfig({ PUBLIC_URL: origin });
const address = 'member@work.example';
const member = { imUserId: 'ou_demo', emailSha256: sha256(address) };
const kntech = buildKntechConfig('prod', { members: [member], emailDomains: ['work.example'] });
const jwt = 'demo.header.signature';
const expiresAt = new Date(Date.now() + 3600_000).toISOString();
const user = { sub: 'ku_demo', provider: 'feishu', name: 'Synthetic', email: address.toUpperCase() };
const im = new NoopAdapter();
let db: Awaited<ReturnType<typeof createTestDb>>;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  db = await createTestDb();
  await db.user.create({ data: { imUserId: member.imUserId, name: 'Existing profile' } });
  app = createApp({ db, im, config: { ...config, kntech } });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => { await db?.$disconnect(); });
const post = (cookie: string, site = origin) => ({
  method: 'POST', headers: { origin: site, cookie, 'content-type': 'application/json' }, body: '{}',
});
const verifyAs = (claims: unknown, status = 200) => {
  const fetch = vi.fn().mockResolvedValue(Response.json(claims, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

it('uses central userinfo and issues only an expiring VSpace session for the existing member', async () => {
  const fetch = verifyAs({ expiresAt, user });
  const response = await app.request('/auth/kntech', post('unrelated=private; kntech_auth_token=' + jwt));
  expect(response.status).toBe(200);
  expect(fetch).toHaveBeenCalledWith('https://auth.knoffice.tech/api/v1/userinfo', expect.objectContaining({
    redirect: 'error', headers: { authorization: 'Bearer ' + jwt, accept: 'application/json' },
  }));
  const cookie = response.headers.get('set-cookie')!;
  expect(cookie).toMatch(/^vspace_session=/);
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('Secure');
  expect(cookie).not.toContain(jwt);
  const me = await app.request('/api/me', { headers: { cookie: cookie.split(';')[0]! } });
  expect(await me.json()).toMatchObject({ name: 'Existing profile' });
  expect(await db.session.findFirstOrThrow()).toMatchObject({ expiresAt: new Date(expiresAt) });
  const removed = createApp({ db, im, config: { ...config, kntech: buildKntechConfig('prod', { members: [] }) } });
  expect((await removed.request('/api/me', { headers: { cookie: cookie.split(';')[0]! } })).status).toBe(401);
});

it('rejects forged headers, anonymous/API-key requests, cross-site exchange, free signup and alternate login', async () => {
  const fetch = verifyAs({ expiresAt, user });
  expect(await (await app.request('/api/auth/options')).json()).toEqual({ feishu: false, devLogin: false, kntech: true });
  for (const cookie of ['', 'kntech_auth_token=kna_demo', 'kntech_auth_token_dev=' + jwt]) {
    const args = post(cookie);
    expect((await app.request('/auth/kntech', { ...args, headers: { ...args.headers, 'X-Kntech-User-Email': address }, body: JSON.stringify({ username: 'Existing profile', email: address }) })).status).toBe(401);
  }
  expect((await app.request('/auth/kntech', post('kntech_auth_token=' + jwt, 'https://other.example'))).status).toBe(403);
  expect((await app.request('/auth/dev-login', post(''))).status).toBe(404);
  expect((await app.request('/auth/feishu')).headers.get('location')).toContain('feishu_unavailable');
  expect(fetch).not.toHaveBeenCalled();
});

it('fails closed for a nonmember, other identity provider, expired login, ambiguous binding or unavailable issuer', async () => {
  const send = () => app.request('/auth/kntech', post('kntech_auth_token=' + jwt));
  for (const claim of [{ ...user, email: 'else@work.example' }, { ...user, email: 'member@other.example' }, { ...user, provider: 'dev' }]) {
    verifyAs({ expiresAt, user: claim });
    expect((await send()).status).toBe(403);
  }
  verifyAs({ expiresAt: '2020-01-01T00:00:00Z', user });
  expect((await send()).status).toBe(401);
  verifyAs({}, 503);
  expect((await send()).status).toBe(503);
  expect(() => buildKntechConfig('prod', { members: [member, { ...member, imUserId: 'ou_other' }], emailDomains: ['work.example'] })).toThrow('重复');
  const pinned = createApp({ db, im, config: { ...config, kntech: buildKntechConfig('prod', {
    members: [{ ...member, subject: 'ku_another' }], emailDomains: ['work.example'],
  }) } });
  verifyAs({ expiresAt, user });
  expect((await pinned.request('/auth/kntech', post('kntech_auth_token=' + jwt))).status).toBe(403);
});
