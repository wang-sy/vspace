import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '@vspace/core/testing';
import { buildKntechConfig } from '../src/auth/kntech.ts';
import { sha256 } from '../src/auth/crypto.ts';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter } from '../src/im/adapter.ts';
import { resolveFeishuRecipients } from '../src/im/recipients.ts';

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db?.$disconnect(); });

it('uses only this app and tenant, and cross-checks roster-pinned addresses before a first login', async () => {
  const appId = 'example-bot';
  const tenantKey = 'example-team';
  const emails = ['linked', 'old', 'conflict', 'unverified', 'foreign'].map(name => name + '@example.org');
  const users = await Promise.all(emails.map(email => db.user.create({ data: { name: '同名', email, imUserId: 'ou_legacy_' + email.split('@')[0] } })));
  const [linked, old, conflict, unverified, foreign] = users;
  await db.feishuIdentity.createMany({ data: [
    { appId, userId: linked!.id, openId: 'ou_current', tenantKey },
    { appId: 'other-app', userId: old!.id, openId: 'ou_other', tenantKey },
    { appId, userId: foreign!.id, openId: 'ou_other_tenant', tenantKey: 'other-tenant' },
  ] });
  const config = loadConfig({});
  config.feishu = { appId, tenantKey, appSecret: 'test-only' };
  config.kntech = buildKntechConfig('prod', { emailDomains: ['example.org'], members: [old!, conflict!, foreign!].map(u => ({
    imUserId: u.imUserId, emailSha256: sha256(u.email!),
  })) });
  const lookupOpenIdsByEmail = vi.fn(async () => new Map([
    [old!.email!, 'ou_correct'], [conflict!.email!, 'ou_current'], [foreign!.email!, 'ou_directory_foreign'],
  ]));
  const im = Object.assign(new NoopAdapter(), { lookupOpenIdsByEmail });
  const result = await resolveFeishuRecipients({ db, config, im }, users.map(u => u.id));
  expect(result).toEqual(new Map([[linked!.id, 'ou_current'], [old!.id, 'ou_correct']]));
  expect(lookupOpenIdsByEmail).toHaveBeenCalledTimes(1);
  expect(lookupOpenIdsByEmail.mock.calls.flat(Infinity)).not.toContain(unverified!.email);
  expect(lookupOpenIdsByEmail.mock.calls.flat(Infinity)).not.toContain(foreign!.email);
  lookupOpenIdsByEmail.mockRejectedValueOnce(new Error('directory unavailable'));
  expect(await resolveFeishuRecipients({ db, config, im }, users.map(u => u.id)))
    .toEqual(new Map([[linked!.id, 'ou_current']]));
});

it('resolves empty-email imports from the verified private roster but always retains an existing app binding', async () => {
  const config = loadConfig({ FEISHU_APP_ID: 'fixture-app', FEISHU_APP_SECRET: 'test', FEISHU_TENANT_KEY: 'fixture-team' });
  const registered = ['first', 'second'].map(k => {
    const address = k + '@corp.example';
    return { imUserId: 'ou_historical_' + k, enterpriseEmail: address, emailSha256: sha256(address) };
  });
  config.kntech = buildKntechConfig('prod', { members: registered, emailDomains: ['corp.example'] });
  const [first, second] = await Promise.all(registered.map(m => db.user.create({ data: { imUserId: m.imUserId, name: '无邮箱历史账号' } })));
  await db.feishuIdentity.create({ data: { appId: config.feishu!.appId, tenantKey: config.feishu!.tenantKey, openId: 'ou_already', userId: first!.id } });
  const lookupOpenIdsByEmail = vi.fn().mockResolvedValue(new Map([[registered[1]!.enterpriseEmail, 'ou_directory_second']]));
  const im = Object.assign(new NoopAdapter(), { lookupOpenIdsByEmail });
  expect(await resolveFeishuRecipients({ db, config, im }, [first!.id, second!.id]))
    .toEqual(new Map([[first!.id, 'ou_already'], [second!.id, 'ou_directory_second']]));
  expect(lookupOpenIdsByEmail).toHaveBeenCalledExactlyOnceWith([registered[1]!.enterpriseEmail]);
});
