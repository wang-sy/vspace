import { upsertUser, type Db, type Tx } from '@vspace/core';
import type { ImProfile } from '../im/adapter.ts';
import { HttpError } from '../http.ts';
import { sha256 } from './crypto.ts';
import { verifyKntechMember, type KntechConfig } from './kntech.ts';

const conflict = () => new HttpError(409, 'identity_conflict', '企业身份与现有账号的关联不一致，请联系管理员核对。');

async function bindIdentity(tx: Tx, key: { appId: string; openId: string }, userId: string, tenantKey: string) {
  const prior = await tx.feishuIdentity.findUnique({ where: { appId_userId: { appId: key.appId, userId } } });
  if (prior && prior.openId !== key.openId) throw conflict();
  const identity = await tx.feishuIdentity.upsert({
    where: { appId_openId: key }, create: { ...key, userId, tenantKey }, update: {},
  });
  if (identity.userId !== userId || identity.tenantKey !== tenantKey) throw conflict();
  return userId;
}

/** Preserve the original, raw open_id account used by VSpace's native Feishu login. */
export async function signInWithNativeFeishu(db: Db, appId: string, profile: ImProfile) {
  const tenantKey = profile.tenantKey;
  if (!tenantKey || !/^ou_[a-zA-Z0-9_-]+$/.test(profile.imUserId)) throw conflict();
  const key = { appId, openId: profile.imUserId };
  return db.$transaction(async tx => {
    const binding = await tx.feishuIdentity.findUnique({ where: { appId_openId: key }, include: { user: true } });
    if (binding) {
      if (binding.tenantKey !== tenantKey) throw conflict();
      if (binding.user.imUserId === key.openId) await upsertUser(tx, profile);
      return binding.userId;
    }
    const raw = await tx.user.findUnique({ where: { imUserId: key.openId }, include: { feishuIdentities: true } });
    // No app ID was stored with a legacy raw record. Once its app or tenant is known, never reassign it.
    if (raw && ((raw.tenantKey && raw.tenantKey !== tenantKey) || raw.feishuIdentities.length)) throw conflict();
    const user = await upsertUser(tx, profile);
    return bindIdentity(tx, key, user.id, tenantKey);
  });
}

export async function signInWithFeishu(
  db: Db,
  app: { appId: string; tenantKey: string },
  profile: ImProfile,
  legacy: KntechConfig | null,
  legacyCookie: string | undefined,
  lookupEmails?: (emails: string[]) => Promise<Map<string, string>>,
  confirmedNew = false,
) {
  if (!app.tenantKey || profile.tenantKey !== app.tenantKey || !/^ou_[a-zA-Z0-9_-]+$/.test(profile.imUserId)) {
    throw new HttpError(403, 'not_member', '请使用本企业的飞书账号登录。');
  }
  const key = { appId: app.appId, openId: profile.imUserId };
  const existing = await db.feishuIdentity.findUnique({ where: { appId_openId: key } });
  if (existing) {
    if (existing.tenantKey !== app.tenantKey) throw conflict();
    return existing.userId;
  }

  const enterpriseEmail = profile.enterpriseEmail?.trim().toLowerCase();
  const address = enterpriseEmail || profile.email?.trim().toLowerCase();
  const parts = address?.split('@');
  const inDomain = parts?.length === 2 && parts[0] && legacy?.emailDomains.includes(parts[1]!);
  let trustedEmail: string | undefined;
  if (inDomain && address) {
    if (address === enterpriseEmail) trustedEmail = address;
    else if (lookupEmails) {
      let resolved: Map<string, string>;
      try { resolved = await lookupEmails([address]); }
      catch { throw new HttpError(503, 'directory_unavailable', '飞书通讯录验证暂时不可用，请稍后重试。'); }
      if (resolved.get(address) === key.openId) trustedEmail = address;
      else if (legacy?.members.some(member => member.emailSha256 === sha256(address))) throw conflict();
    }
  }
  const digest = trustedEmail && sha256(trustedEmail);
  const unionId = profile.unionId;
  const targets = new Set<string>();
  const roster = legacy?.members.filter(member =>
    (unionId && unionId === member.providerUserId) || (digest && member.emailSha256 === digest),
  ) ?? [];
  if (roster.length > 1) throw conflict();
  for (const member of roster) targets.add(member.imUserId);

  // On the first visit a still-valid old enterprise login can identify an unlisted historical account.
  // Outages must not provision a duplicate while attempting this migration.
  if (legacy && legacyCookie && !roster.length) {
    try {
      const verified = await verifyKntechMember(legacy, legacyCookie);
      if ((unionId && unionId === verified.providerUserId) || (trustedEmail && trustedEmail === verified.email)) {
        targets.add(verified.imUserId);
      }
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 401)) throw error;
    }
  }
  const canonical = 'feishu:' + key.appId + ':' + key.openId;
  const preferredId = [...targets][0] ?? canonical;
  targets.add(canonical);

  return db.$transaction(async tx => {
    const raw = await tx.user.findUnique({ where: { imUserId: key.openId }, include: { feishuIdentities: true } });
    if (raw && !targets.has(raw.imUserId)) {
      // An upgraded native workspace may switch modes before anyone signs in under the new schema.
      if (!legacy && raw.tenantKey === app.tenantKey && !raw.feishuIdentities.length) targets.add(raw.imUserId);
      else throw conflict();
    }
    const accounts = await tx.user.findMany({ where: { imUserId: { in: [...targets] } }, take: 2, select: { id: true } });
    if (accounts.length > 1) throw conflict();
    if (!accounts.length && preferredId === canonical && !confirmedNew) {
      // Name and historical contact address are ambiguity signals only. They never grant access to an account.
      const legacyFilters = legacy ? [
        { imUserId: { startsWith: legacy.accountPrefix } },
        { imUserId: { in: legacy.members.map(member => member.imUserId) } },
      ] : [];
      const possibleOldAccount = await tx.user.findFirst({ where: {
        AND: [
          { OR: [...legacyFilters, { imUserId: { startsWith: 'ou_' }, OR: [{ tenantKey: null }, { tenantKey: app.tenantKey }] }] },
          { OR: [{ name: profile.name }, ...(address ? [{ email: address }] : [])] },
        ],
      }, select: { id: true } });
      if ((legacy && !trustedEmail) || possibleOldAccount) {
        throw new HttpError(409, 'identity_unlinked', '现有账号归属待核对。');
      }
    }
    const account = accounts[0] ?? await tx.user.upsert({
      where: { imUserId: preferredId },
      create: { imUserId: preferredId, name: profile.name, avatarUrl: profile.avatarUrl, email: profile.email, tenantKey: app.tenantKey },
      update: {},
      select: { id: true },
    });
    return bindIdentity(tx, key, account.id, app.tenantKey);
  });
}
