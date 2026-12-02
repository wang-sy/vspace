import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '@vspace/core/testing';
import { loadConfig } from '../src/config.ts';
import { createApp } from '../src/app.ts';
import { buildKntechConfig } from '../src/auth/kntech.ts';
import { sha256 } from '../src/auth/crypto.ts';
import { signInWithFeishu } from '../src/auth/feishu-identity.ts';
import { FeishuAdapter } from '../src/im/feishu.ts';
import { resolveFeishuRecipients } from '../src/im/recipients.ts';
import type { ImProfile } from '../src/im/adapter.ts';

const env = {
  PUBLIC_URL: 'https://vspace.knoffice.tech',
  VSPACE_FEISHU_LOGIN: 'true',
  FEISHU_APP_ID: 'cli_test', FEISHU_APP_SECRET: 'local-only', FEISHU_TENANT_KEY: 'tenant-a',
};
const config = loadConfig(env);
const provider = config.feishu!;
const legacyEmail = 'legacy@corp.example';
const oldIdentity = 'ou_old_app';
const legacy = buildKntechConfig('prod', {
  emailDomains: ['corp.example'],
  members: [{ imUserId: oldIdentity, emailSha256: sha256(legacyEmail) }],
});
const profile: ImProfile = {
  imUserId: 'ou_new_app', name: '同名成员', email: legacyEmail, avatarUrl: null, tenantKey: provider.tenantKey,
};
let db: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db?.$disconnect(); });
afterEach(() => vi.unstubAllGlobals());

it('requires a pinned tenant and credentials to select the dedicated application', () => {
  for (const field of ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_TENANT_KEY']) {
    expect(() => loadConfig({ ...env, [field]: '' })).toThrow('VSPACE_FEISHU_LOGIN');
  }
});

it('uses the VSpace OAuth application, migrates an enterprise roster identity and retains ownership', async () => {
  const user = await db.user.create({ data: { name: profile.name, imUserId: oldIdentity } });
  const app = createApp({ db, config: { ...config, kntech: legacy }, im: new FeishuAdapter(provider) });
  const options = await app.request('/api/auth/options');
  expect(await options.json()).toEqual({ feishu: true, devLogin: false, kntech: false });
  expect((await app.request('/auth/kntech', { method: 'POST' })).status).toBe(404);
  const start = await app.request('/auth/feishu?next=/mine');
  const destination = new URL(start.headers.get('location')!);
  expect(destination.searchParams.get('client_id')).toBe(provider.appId);
  expect(destination.searchParams.get('target_tenant')).toBe(provider.tenantKey);
  expect(destination.searchParams.get('scope')).toBe('contact:user.email:readonly');
  const state = destination.searchParams.get('state')!;
  const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
  const upstream = vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'test-only' }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: {
      open_id: profile.imUserId, name: profile.name, tenant_key: provider.tenantKey, enterprise_email: legacyEmail.toUpperCase(),
    } }));
  vi.stubGlobal('fetch', upstream);
  const callback = await app.request('/auth/feishu/callback?code=test&state=' + state, { headers: { cookie } });
  expect(callback.headers.get('location')).toBe('/mine');
  const sessionCookie = callback.headers.getSetCookie().find(v => v.startsWith('vspace_session='))!.split(';')[0]!;
  expect(await (await app.request('/api/me', { headers: { cookie: sessionCookie } })).json()).toMatchObject({ id: user.id });
  expect(await db.feishuIdentity.findUnique({ where: { appId_userId: { appId: provider.appId, userId: user.id } } }))
    .toMatchObject({ openId: profile.imUserId, tenantKey: provider.tenantKey });
  expect(await signInWithFeishu(db, provider, profile, null, undefined)).toBe(user.id);
});

it('separates personal email, a matching display name and open IDs from other applications or tenants', async () => {
  const spoof = { ...profile, imUserId: 'ou_contact_only' };
  await expect(signInWithFeishu(db, provider, spoof, legacy, undefined)).rejects.toMatchObject({ code: 'identity_unlinked' });
  const first = await signInWithFeishu(db, provider, spoof, legacy, undefined, undefined, true);
  const old = await db.user.findUniqueOrThrow({ where: { imUserId: oldIdentity } });
  expect(first).not.toBe(old.id);
  const second = await signInWithFeishu(db, { ...provider, appId: 'cli_other' }, spoof, null, undefined, undefined, true);
  expect(second).not.toBe(first);
  await expect(signInWithFeishu(db, provider, { ...spoof, tenantKey: 'other' }, legacy, undefined)).rejects.toThrow('本企业');
  await expect(signInWithFeishu(db, provider, { ...spoof, tenantKey: null }, legacy, undefined)).rejects.toThrow('本企业');
  await expect(signInWithFeishu(db, provider, {
    ...profile, imUserId: 'ou_other_employee', enterpriseEmail: legacyEmail,
  }, legacy, undefined)).rejects.toThrow('关联不一致');
});

it('keeps raw native OAuth accounts and immediately resolves notifications with the current app', async () => {
  const native = loadConfig({ ...env, VSPACE_FEISHU_LOGIN: 'false', FEISHU_TENANT_KEY: '' });
  const im = new FeishuAdapter(native.feishu!);
  const deps = { db, config: native, im };
  const app = createApp(deps);
  const info = { open_id: 'ou_native_legacy', name: '原生登录成员', tenant_key: provider.tenantKey };
  const old = await db.user.create({ data: { imUserId: info.open_id, tenantKey: info.tenant_key, name: '之前的名称' } });
  const start = await app.request('/auth/feishu?next=/mine');
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'test-only' }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: info })));
  const callback = await app.request('/auth/feishu/callback?code=test&state=' + state, { headers: { cookie } });
  expect(callback.headers.get('location')).toBe('/mine');
  expect(await resolveFeishuRecipients(deps, [old.id])).toEqual(new Map([[old.id, info.open_id]]));
  expect(await db.user.findUnique({ where: { id: old.id } })).toMatchObject({ name: info.name });
  expect(await signInWithFeishu(db, provider, { ...profile, imUserId: info.open_id }, null, undefined)).toBe(old.id);
});

it('preserves a proven native identity on first dedicated login and flags possible cross-app historical duplicates', async () => {
  const old = await db.user.create({ data: { imUserId: 'ou_before_cutover', tenantKey: provider.tenantKey, name: '切换前成员' } });
  expect(await signInWithFeishu(db, provider, { ...profile, imUserId: old.imUserId }, null, undefined)).toBe(old.id);
  const changedApp = { ...profile, imUserId: 'ou_after_app_change', name: old.name };
  await expect(signInWithFeishu(db, provider, changedApp, null, undefined)).rejects.toMatchObject({ code: 'identity_unlinked' });
  const collisions = await db.user.count({ where: { imUserId: { contains: changedApp.imUserId } } });
  expect(collisions).toBe(0);
});

it('cross-checks ordinary work email with the app directory, admitting a verified new member once', async () => {
  const email = 'fresh@corp.example';
  const person = { ...profile, name: '新成员', imUserId: 'ou_fresh', email };
  const directory = vi.fn().mockResolvedValue(new Map([[email, person.imUserId]]));
  const user = await signInWithFeishu(db, provider, person, legacy, undefined, directory);
  expect(directory).toHaveBeenCalledWith([email]);
  expect(await signInWithFeishu(db, provider, person, legacy, undefined, directory)).toBe(user);
  expect(directory).toHaveBeenCalledTimes(1);
  const stale = { ...person, imUserId: 'ou_stale', email: legacyEmail };
  await expect(signInWithFeishu(db, provider, stale, legacy, undefined, directory, true))
    .rejects.toMatchObject({ code: 'identity_conflict' });
});

it('binds a roster account after the contact directory verifies its ordinary work email', async () => {
  const email = 'directory-member@corp.example';
  const old = await db.user.create({ data: { imUserId: 'ou_old_directory_app', name: '旧成员' } });
  const known = buildKntechConfig('prod', {
    emailDomains: ['corp.example'], members: [{ imUserId: old.imUserId, emailSha256: sha256(email) }],
  });
  const person = { ...profile, email, imUserId: 'ou_vspace_directory' };
  const lookup = vi.fn().mockResolvedValue(new Map([[email, person.imUserId]]));
  expect(await signInWithFeishu(db, provider, person, known, undefined, lookup)).toBe(old.id);
});

it('matches a verified unlisted enterprise account only with corroborating identity', async () => {
  const sub = 'subject_demo';
  const openId = 'ou_unlisted';
  const user = await db.user.create({ data: { imUserId: legacy.accountPrefix + sha256(sub), name: '旧成员' } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    user: { provider: 'feishu', sub, name: '旧成员', providerUserId: 'on_stable_union' },
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })));
  expect(await signInWithFeishu(db, provider, { ...profile, imUserId: openId, unionId: 'on_stable_union' },
    legacy, 'mock.header.signature')).toBe(user.id);
});

it('asks before provisioning an uncertain account and accepts the join decision only from the workspace', async () => {
  const app = createApp({ db, config: { ...config, kntech: legacy }, im: new FeishuAdapter(provider) });
  const callback = async (start: Response) => {
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'test-only' }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { open_id: 'ou_no_email', tenant_key: provider.tenantKey, name: '无邮箱新成员' } })));
    return app.request('/auth/feishu/callback?code=test&state=' + state, { headers: { cookie } });
  };
  const first = await callback(await app.request('/auth/feishu?next=/mine'));
  expect(first.headers.get('location')).toContain('identity_unlinked');
  expect(await db.feishuIdentity.count({ where: { openId: 'ou_no_email' } })).toBe(0);
  expect((await app.request('/auth/feishu/join', { method: 'POST', headers: { origin: 'https://elsewhere.example' } })).status).toBe(403);
  const joinCookie = first.headers.getSetCookie().reverse().find(value => value.startsWith('vspace_oauth_state=') && !value.includes('Max-Age=0'))!.split(';')[0]!;
  const request = () => app.request('/auth/feishu/join?next=/ignore-client-supplied-path', {
    method: 'POST', headers: { origin: config.publicUrl, cookie: joinCookie },
  });
  const join = await request();
  expect(join.status).toBe(303);
  expect(join.headers.get('location')).toBe('/mine');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((await request()).status).toBe(403);
  expect(await db.feishuIdentity.count({ where: { openId: 'ou_no_email' } })).toBe(1);
});

it('validates the private roster email against its frozen digest and domain on startup', () => {
  const email = 'fixture-roster@corp.example';
  const member = { imUserId: 'ou_pinned_fixture', emailSha256: sha256(email), enterpriseEmail: '  ' + email.toUpperCase() + '  ' };
  const load = (entry: object, domains = ['corp.example']) => buildKntechConfig('prod', { members: [entry], emailDomains: domains });
  expect(load(member).members[0]?.enterpriseEmail).toBe(email);
  expect(() => load(member, ['other.example'])).toThrow('域或摘要');
  expect(() => load({ ...member, emailSha256: undefined })).toThrow('域或摘要');
  expect(() => load({ ...member, emailSha256: sha256('wrong') })).toThrow('域或摘要');
});

it('claims a missing-email imported account through the VSpace directory exactly once and rejects collisions', async () => {
  const addresses = ['private-one@corp.example', 'private-two@corp.example'];
  const records = addresses.map((enterpriseEmail, i) => ({ imUserId: 'ou_private_legacy_' + i, enterpriseEmail, emailSha256: sha256(enterpriseEmail) }));
  const known = buildKntechConfig('prod', { members: records, emailDomains: ['corp.example'] });
  const old = await db.user.create({ data: { imUserId: records[0]!.imUserId, name: '历史导入' } });
  const noMail = { ...profile, name: '合成用户', imUserId: 'ou_private_current', email: null };
  const bad = { ...noMail, imUserId: 'ou_bad_duplicate' };
  const lookup = vi.fn().mockRejectedValueOnce(Error('mock outage'))
    .mockResolvedValueOnce(new Map(addresses.map(addr => [addr, bad.imUserId])))
    .mockResolvedValueOnce(new Map([[addresses[0], noMail.imUserId]]));
  await expect(signInWithFeishu(db, provider, bad, known, undefined, lookup)).rejects.toMatchObject({ code: 'directory_unavailable' });
  await expect(signInWithFeishu(db, provider, bad, known, undefined, lookup)).rejects.toMatchObject({ code: 'identity_conflict' });
  expect(await db.feishuIdentity.count({ where: { openId: bad.imUserId } })).toBe(0);
  expect(await signInWithFeishu(db, provider, noMail, known, undefined, lookup)).toBe(old.id);
  expect(await signInWithFeishu(db, provider, noMail, known, undefined, lookup)).toBe(old.id);
  expect(lookup).toHaveBeenCalledTimes(3);
  expect(lookup).toHaveBeenLastCalledWith(addresses);
  expect((await db.user.findUniqueOrThrow({ where: { id: old.id } })).email).toBeNull();
});

it('rejects a roster email match that conflicts with an established stable provider identity', async () => {
  const email = 'historical-owner@corp.example';
  const user = await db.user.create({ data: { name: '历史成员', imUserId: 'historical-proof-owner',
    legacyUnionIdHash: sha256('on_established_owner') } });
  const known = buildKntechConfig('prod', { emailDomains: ['corp.example'], members: [
    { imUserId: user.imUserId, emailSha256: sha256(email) },
  ] });
  await expect(signInWithFeishu(db, provider, {
    ...profile, imUserId: 'ou_conflicting_stable_identity', enterpriseEmail: email, unionId: 'on_different_owner',
  }, known, undefined)).rejects.toMatchObject({ code: 'identity_conflict' });
  expect(await db.feishuIdentity.count({ where: { userId: user.id } })).toBe(0);
});
