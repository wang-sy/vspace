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

export function feishuUnionHash(id?: string | null) {
  return id && /^on_[A-Za-z0-9_-]+$/.test(id) ? sha256(id) : undefined;
}

type LookupEmails = (emails: string[]) => Promise<Map<string, string>>;
type FeishuApplication = { appId: string; tenantKey: string };

function requireTenant(app: FeishuApplication, profile: ImProfile) {
  if (!app.tenantKey || profile.tenantKey !== app.tenantKey || !/^ou_[a-zA-Z0-9_-]+$/.test(profile.imUserId)) {
    throw new HttpError(403, 'not_member', '请使用本企业的飞书账号登录。');
  }
}

async function fromDirectory(lookup: LookupEmails | undefined, emails: string[]) {
  if (lookup) {
    try { return await lookup(emails); }
    catch { /* Surface one retryable error without including private directory data. */ }
  }
  throw new HttpError(503, 'directory_unavailable', '飞书通讯录验证暂时不可用，请稍后重试。');
}

async function checkRoster(db: Db, profile: ImProfile, legacy: KntechConfig | null, lookupEmails?: LookupEmails) {
  const enterpriseEmail = profile.enterpriseEmail?.trim().toLowerCase();
  const address = enterpriseEmail || profile.email?.trim().toLowerCase();
  const parts = address?.split('@');
  const inDomain = parts?.length === 2 && parts[0] && legacy?.emailDomains.includes(parts[1]!);
  let trustedEmail: string | undefined;
  if (inDomain && address) {
    if (address === enterpriseEmail) trustedEmail = address;
    else if (lookupEmails) {
      const resolved = await fromDirectory(lookupEmails, [address]);
      if (resolved.get(address) === profile.imUserId) trustedEmail = address;
      else if (legacy?.members.some(member => member.emailSha256 === sha256(address))) throw conflict();
    }
  }
  const digest = trustedEmail && sha256(trustedEmail);
  const unionId = profile.unionId;
  const roster = legacy?.members.filter(member =>
    (unionId && unionId === member.providerUserId) || (digest && member.emailSha256 === digest),
  ) ?? [];
  if (roster.length > 1) throw conflict();
  let match = roster[0];
  if (!match && !trustedEmail) {
    const candidates = legacy?.members.filter(m => m.enterpriseEmail) ?? [];
    if (candidates.length) {
      const unionProof = feishuUnionHash(unionId);
      const owner = unionProof && await db.user.findUnique({ where: { legacyUnionIdHash: unionProof }, select: { imUserId: true } });
      if (owner) return { address, trustedEmail, digest, unionId, roster: owner };
      const mapped = await fromDirectory(lookupEmails, candidates.map(m => m.enterpriseEmail!));
      const hits = candidates.filter(m => mapped.get(m.enterpriseEmail!) === profile.imUserId);
      if (hits.length > 1) throw conflict();
      match = hits[0];
      trustedEmail = match?.enterpriseEmail;
    }
  }
  if (match && ((digest && match.emailSha256 && digest !== match.emailSha256) ||
      (unionId && match.providerUserId?.startsWith('on_') && unionId !== match.providerUserId))) throw conflict();
  return { address: trustedEmail ?? address, trustedEmail, digest: trustedEmail && sha256(trustedEmail), unionId, roster: match };
}

export interface LinkChallenge { id: string; userId: string; feishuLinkHash: string }
export const invalidLink = () => new HttpError(403, 'link_session', '关联会话已变更或过期，请从设置重新发起。');

export async function finishAccountLink(
  db: Db, app: FeishuApplication, profile: ImProfile, challenge: LinkChallenge, legacy: KntechConfig | null, lookup?: LookupEmails,
) {
  requireTenant(app, profile);
  const { roster, digest, unionId } = await checkRoster(db, profile, legacy, lookup);
  return db.$transaction(async tx => {
    const now = new Date();
    const used = await tx.session.updateMany({
      where: { ...challenge, expiresAt: { gt: now }, feishuLinkExpiresAt: { gt: now } },
      data: { feishuLinkHash: null, feishuLinkExpiresAt: null },
    });
    if (used.count !== 1) throw invalidLink();
    const user = await tx.user.findUniqueOrThrow({ where: { id: challenge.userId } });
    const unionProof = feishuUnionHash(unionId);
    if (user.legacyUnionIdHash && unionProof && user.legacyUnionIdHash !== unionProof) throw conflict();
    if (user.legacyEmailHash && user.legacyEmailHash !== digest && (!unionProof || user.legacyUnionIdHash !== unionProof)) throw conflict();
    const own = legacy?.members.find(member => member.imUserId === user.imUserId);
    if (roster && roster.imUserId !== user.imUserId) throw conflict();
    if (own?.providerUserId?.startsWith('on_') && unionId && own.providerUserId !== unionId) throw conflict();
    if (own?.emailSha256 && own.emailSha256 !== digest && (digest || !unionId || unionId !== own.providerUserId)) throw conflict();
    const key = { appId: app.appId, openId: profile.imUserId };
    const other = await tx.user.findFirst({ where: { id: { not: user.id }, imUserId: { in: [
      key.openId, 'feishu:' + key.appId + ':' + key.openId,
    ] } }, select: { id: true } });
    if (other) throw conflict();
    return bindIdentity(tx, key, user.id, app.tenantKey);
  });
}

export async function signInWithFeishu(
  db: Db,
  app: FeishuApplication,
  profile: ImProfile,
  legacy: KntechConfig | null,
  legacyCookie: string | undefined,
  lookupEmails?: LookupEmails,
  confirmedNew = false,
) {
  requireTenant(app, profile);
  const key = { appId: app.appId, openId: profile.imUserId };
  const existing = await db.feishuIdentity.findUnique({ where: { appId_openId: key } });
  if (existing) {
    if (existing.tenantKey !== app.tenantKey) throw conflict();
    return existing.userId;
  }

  const { address, trustedEmail, digest, unionId, roster } = await checkRoster(db, profile, legacy, lookupEmails);
  const targets = new Set(roster ? [roster.imUserId] : []);

  // On the first visit a still-valid old enterprise login can identify an unlisted historical account.
  // Outages must not provision a duplicate while attempting this migration.
  if (legacy && legacyCookie && !roster) {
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
    const unionProof = feishuUnionHash(unionId);
    const witnesses = await tx.user.findMany({
      where: { OR: [...(digest ? [{ legacyEmailHash: digest }] : []), ...(unionProof ? [{ legacyUnionIdHash: unionProof }] : [])] },
      select: { imUserId: true, legacyUnionIdHash: true }, take: 2,
    });
    if (witnesses.length > 1) throw conflict();
    if (witnesses[0]) {
      const owner = witnesses[0];
      if ((preferredId !== canonical && owner.imUserId !== preferredId) ||
          (owner.legacyUnionIdHash && unionProof && owner.legacyUnionIdHash !== unionProof)) throw conflict();
      targets.add(owner.imUserId);
    }
    const raw = await tx.user.findUnique({ where: { imUserId: key.openId }, include: { feishuIdentities: true } });
    if (raw && !targets.has(raw.imUserId)) {
      // An upgraded native workspace may switch modes before anyone signs in under the new schema.
      if (!legacy && raw.tenantKey === app.tenantKey && !raw.feishuIdentities.length) targets.add(raw.imUserId);
      else throw conflict();
    }
    const accounts = await tx.user.findMany({ where: { imUserId: { in: [...targets] } }, take: 2,
      select: { id: true, legacyEmailHash: true, legacyUnionIdHash: true } });
    if (accounts.length > 1) throw conflict();
    const historical = accounts[0];
    if (historical?.legacyUnionIdHash && unionProof && historical.legacyUnionIdHash !== unionProof) throw conflict();
    if (historical?.legacyEmailHash && digest && historical.legacyEmailHash !== digest &&
        (!unionProof || historical.legacyUnionIdHash !== unionProof)) throw conflict();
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
    if (digest || unionProof) await tx.user.update({ where: { id: account.id }, data: { legacyEmailHash: digest || undefined, legacyUnionIdHash: unionProof } });
    return bindIdentity(tx, key, account.id, app.tenantKey);
  });
}
