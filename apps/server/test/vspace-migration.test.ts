import { createTestDb } from '@vspace/core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { buildKntechConfig } from '../src/auth/kntech.ts';
import { hmac, randomToken, sha256 } from '../src/auth/crypto.ts';
import { issueApiToken } from '../src/auth/session.ts';
import { loadConfig } from '../src/config.ts';
import { FeishuAdapter } from '../src/im/feishu.ts';

const origin = 'https://vspace.knoffice.tech';
const tenant = 'tenant_fixture';
const pilot = loadConfig({
  PUBLIC_URL: origin, FEISHU_APP_ID: 'cli_fixture', FEISHU_APP_SECRET: 'test-only',
  FEISHU_TENANT_KEY: tenant, VSPACE_FEISHU_LOGIN_PILOT_APP_ID: 'cli_fixture',
});
type Fixture = { key: string; oldId: string; openId: string; email?: string; unionId?: string };
const roster: Fixture[] = [
  ...Array.from({ length: 19 }, (_, i) => ({
    key: 'mail-' + i, oldId: 'ou_old_' + i, openId: 'ou_new_' + i, email: 'person' + i + '@corp.example',
  })),
  ...Array.from({ length: 3 }, (_, i) => ({
    key: 'union-' + i, oldId: 'kntech:prod:' + sha256('fixture-sub-' + i), openId: 'ou_new_union_' + i, unionId: 'on_stable_' + i,
  })),
];
const kntech = buildKntechConfig('prod', { emailDomains: ['corp.example'], members: roster.map(f => ({
  imUserId: f.oldId, ...(f.email ? { emailSha256: sha256(f.email) } : { providerUserId: f.unionId }),
})) });
const config = { ...pilot, kntech };
const im = new FeishuAdapter(pilot.feishu!);
let db: Awaited<ReturnType<typeof createTestDb>>;
let app: ReturnType<typeof createApp>;
let pilotApp: ReturnType<typeof createApp>;
beforeAll(async () => {
  db = await createTestDb();
  pilotApp = createApp({ db, config, im });
  app = createApp({ db, config: { ...config, dedicatedFeishuLogin: true, pilotFeishuLogin: false }, im });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => { await db?.$disconnect(); });

/** All business and auth calls go through Hono, SQLite and the real Feishu adapter. Only upstream HTTP is faked. */
function upstream(person: Fixture, centralSubject?: string) {
  let exchanges = 0, profiles = 0, proofs = 0, centralChecks = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (url === kntech.issuer + '/api/v1/userinfo' && centralSubject) {
      centralChecks++;
      return Response.json({ expiresAt: new Date(Date.now() + 3600_000).toISOString(), user: {
        provider: 'feishu', sub: centralSubject, name: '旧成员 ' + person.key, email: person.email,
      } });
    }
    if (new URL(url).origin !== 'https://open.feishu.cn') throw Error('Unexpected external call ' + path);
    if (path.endsWith('/oauth/token')) {
      exchanges++;
      expect(JSON.parse(String(init.body))).toMatchObject({ client_id: pilot.feishu!.appId, code: 'local-code' });
      return Response.json({ access_token: 'fixture-access' });
    }
    if (path.endsWith('/user_info')) {
      profiles++;
      return Response.json({ code: 0, data: { open_id: person.openId, union_id: person.unionId,
        email: person.email, name: '飞书成员 ' + person.key, tenant_key: tenant } });
    }
    if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fake-directory', expire: 7200 });
    if (path.endsWith('/batch_get_id') && person.email) {
      proofs++;
      expect(new URL(url).searchParams.get('user_id_type')).toBe('open_id');
      expect(JSON.parse(String(init.body)).emails).toEqual([person.email]);
      return Response.json({ code: 0, data: { user_list: [{ email: person.email, user_id: person.openId }] } });
    }
    throw Error('Unexpected external call ' + path);
  }));
  return () => ({ exchanges, profiles, proofs, centralChecks });
}

function cookieFrom(res: Response, name: string) {
  const value = res.headers.getSetCookie().find(c => c.startsWith(name + '='));
  expect(value).toBeDefined();
  return value!.split(';')[0]!;
}
async function legacySession(userId: string) {
  const token = randomToken();
  await db.session.create({ data: { id: hmac(config.sessionSecret, token), userId, expiresAt: new Date(Date.now() + 60_000) } });
  return 'vspace_session=' + token;
}
async function originalData(userId: string, key: string) {
  const token = await issueApiToken({ db, config, im }, { userId, kind: 'cli', clientName: 'existing-' + key });
  const headers = { authorization: 'Bearer ' + token.accessToken, 'content-type': 'application/json' };
  const add = async (path: string, data: unknown) => {
    const res = await pilotApp.request(path, { method: 'POST', headers, body: JSON.stringify(data) });
    expect(res.status, path).toBe(201);
    return (await res.json() as { id: string }).id;
  };
  const requirement = await add('/api/requirements', { title: '需求 ' + key, ownerId: userId });
  const task = await add('/api/tasks', { title: '任务 ' + key, assigneeId: userId, requirementId: requirement });
  const comment = await add('/api/comments', { node: { type: 'task', id: task }, body: '来自旧账号 ' + key });
  return { requirement, task, comment, token };
}
async function assertOwnership(userId: string, cookie: string, data: Awaited<ReturnType<typeof originalData>>) {
  const read = async (path: string, headers: Record<string, string>) => {
    const response = await app.request(path, { headers });
    expect(response.status, path).toBe(200);
    return response.json();
  };
  expect(await read('/api/me', { cookie })).toMatchObject({ id: userId });
  expect(await read('/api/me', { authorization: 'Bearer ' + data.token.accessToken })).toMatchObject({ id: userId });
  expect(await read('/api/requirements/' + data.requirement, { cookie })).toMatchObject({ id: data.requirement, owner: { id: userId }, createdBy: { id: userId } });
  expect(await read('/api/tasks/' + data.task, { cookie })).toMatchObject({ id: data.task, assignee: { id: userId }, createdBy: { id: userId } });
  expect(await read('/api/comments/' + data.comment, { cookie })).toMatchObject({ id: data.comment, author: { id: userId } });
}
async function authorize(next: string, session = '') {
  const start = await app.request('/auth/feishu/login?next=' + encodeURIComponent(next), { method: 'POST', headers: { origin, cookie: session } });
  expect(start.status).toBe(303);
  const url = new URL(start.headers.get('location')!);
  expect(url.hostname).toBe('accounts.feishu.cn');
  expect(url.searchParams.get('target_tenant')).toBe(tenant);
  return { state: url.searchParams.get('state')!, cookie: cookieFrom(start, 'vspace_oauth_state') };
}
function callback(auth: Awaited<ReturnType<typeof authorize>>, session = '') {
  return app.request('/auth/feishu/callback?code=local-code&state=' + auth.state, { headers: { cookie: [session, auth.cookie].filter(Boolean).join('; ') } });
}

it.each(roster)('preserves ownership with one fresh-device OAuth exchange for $key', async person => {
  const user = await db.user.create({ data: { imUserId: person.oldId, name: '历史成员 ' + person.key } });
  const data = await originalData(user.id, person.key);
  const before = await db.user.count();
  const requests = upstream(person);
  const begin = vi.spyOn(im, 'authorizeUrl');
  const next = '/requirements/' + data.requirement;
  const done = await callback(await authorize(next));
  expect(done.headers.get('location')).toBe(next);
  await assertOwnership(user.id, cookieFrom(done, 'vspace_session'), data);
  expect(await db.user.count()).toBe(before);
  expect(await db.feishuIdentity.findFirst({ where: { userId: user.id } })).toMatchObject({ appId: pilot.feishu!.appId, openId: person.openId, tenantKey: tenant });
  expect(begin).toHaveBeenCalledTimes(1);
  expect(requests()).toEqual({ exchanges: 1, profiles: 1, proofs: person.email ? 1 : 0, centralChecks: 0 });
});

it('binds the old active session in one OAuth and rejects another session without consuming the code', async () => {
  const key = 'active';
  const person = { key, oldId: 'kntech:prod:' + sha256(key), openId: 'ou_active' };
  const user = await db.user.create({ data: { imUserId: person.oldId, name: key } });
  const data = await originalData(user.id, key);
  const original = await legacySession(user.id);
  const another = await legacySession(user.id);
  const requests = upstream(person);
  const begin = vi.spyOn(im, 'authorizeUrl');
  const next = '/tasks/' + data.task + '?tab=comments#follow-up';
  const auth = await authorize(next, original);
  expect((await callback(auth, another)).headers.get('location')).toContain('link_session');
  expect(requests().exchanges).toBe(0);
  const done = await callback(auth, original);
  expect(done.headers.get('location')).toBe(next);
  await assertOwnership(user.id, cookieFrom(done, 'vspace_session'), data);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(requests()).toEqual({ exchanges: 1, profiles: 1, proofs: 0, centralChecks: 0 });
});

it('preserves an unlisted account on a new device after its first pilot-period enterprise login', async () => {
  const subject = 'unlisted-employee';
  const person = { key: subject, oldId: kntech.accountPrefix + sha256(subject), email: 'unlisted@corp.example', openId: 'ou_unlisted' };
  const requests = upstream(person, subject);
  const central = await pilotApp.request('/auth/kntech', { method: 'POST', headers: { origin, cookie: 'kntech_auth_token=fake.mock.jwt' } });
  expect(central.status).toBe(200);
  const oldCookie = cookieFrom(central, 'vspace_session');
  const oldMe = await pilotApp.request('/api/me', { headers: { cookie: oldCookie } });
  const { id } = await oldMe.json() as { id: string };
  expect(await db.user.findUnique({ where: { id } })).toMatchObject({ imUserId: person.oldId, legacyEmailHash: sha256(person.email) });
  const data = await originalData(id, subject);
  const before = await db.user.count();
  const begin = vi.spyOn(im, 'authorizeUrl');
  const next = '/tasks/' + data.task;
  const done = await callback(await authorize(next));
  expect(done.headers.get('location')).toBe(next);
  await assertOwnership(id, cookieFrom(done, 'vspace_session'), data);
  expect(await db.user.count()).toBe(before);
  expect(begin).toHaveBeenCalledTimes(1);
  expect(requests()).toEqual({ exchanges: 1, profiles: 1, proofs: 1, centralChecks: 1 });
});
