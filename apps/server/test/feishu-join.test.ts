import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb } from '@vspace/core/testing';
import type { Db } from '@vspace/core';
import { sha256 } from '../src/auth/crypto.ts';
import { consumeFeishuJoinTicket, issueFeishuJoinTicket, startFeishuJoinTicketCleanup } from '../src/auth/feishu-join.ts';
import type { ImProfile } from '../src/im/adapter.ts';

const app = { appId: 'app_fixture', tenantKey: 'tenant_fixture' };
const profile: ImProfile = {
  imUserId: 'ou_join_fixture', name: 'Fixture', tenantKey: app.tenantKey,
  email: 'test@example.invalid', enterpriseEmail: 'test@example.invalid', unionId: 'on_fixture', avatarUrl: null,
};
let db: Db;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.$disconnect(); });

it('binds the opaque continuation to its app and tenant and consumes it once across concurrent requests', async () => {
  const next = '/tasks/t?tab=details';
  const token = await issueFeishuJoinTicket(db, app, profile, next);
  const row = await db.feishuJoinTicket.findUniqueOrThrow({ where: { tokenHash: sha256(token) } });
  expect(JSON.stringify(row)).not.toContain(token);
  expect(token).not.toContain(profile.imUserId);
  for (const other of [{ ...app, appId: 'other' }, { ...app, tenantKey: 'other' }]) {
    await expect(consumeFeishuJoinTicket(db, other, token)).rejects.toMatchObject({ code: 'join_expired' });
  }
  const attempts = await Promise.allSettled([consumeFeishuJoinTicket(db, app, token), consumeFeishuJoinTicket(db, app, token)]);
  expect(attempts.filter(r => r.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: { profile, next } }]);
  expect(attempts.filter(r => r.status === 'rejected')).toHaveLength(1);
  await expect(consumeFeishuJoinTicket(db, app, token)).rejects.toMatchObject({ code: 'join_expired' });
  expect(await db.feishuJoinTicket.findUnique({ where: { tokenHash: sha256(token) } })).toBeNull();
});

it('rejects invalid issuer identity, expired or missing credentials and purges abandoned profiles', async () => {
  await expect(issueFeishuJoinTicket(db, app, { ...profile, tenantKey: 'different' }, '/')).rejects.toMatchObject({ code: 'not_member' });
  await expect(consumeFeishuJoinTicket(db, app, undefined)).rejects.toMatchObject({ code: 'join_expired' });
  const old = await issueFeishuJoinTicket(db, app, profile, '/mine');
  await db.feishuJoinTicket.update({ where: { tokenHash: sha256(old) }, data: { expiresAt: new Date(0) } });
  await expect(consumeFeishuJoinTicket(db, app, old)).rejects.toMatchObject({ code: 'join_expired' });
  const stop = startFeishuJoinTicketCleanup(db);
  try {
    await vi.waitFor(async () => expect(await db.feishuJoinTicket.count()).toBe(0));
  } finally { stop(); }
  const token = await issueFeishuJoinTicket(db, app, profile, '//outside.example');
  expect((await consumeFeishuJoinTicket(db, app, token)).next).toBe('/');
});
