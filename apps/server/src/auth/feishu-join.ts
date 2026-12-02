import type { Db } from '@vspace/core';
import type { Config } from '../config.ts';
import { HttpError } from '../http.ts';
import type { ImProfile } from '../im/adapter.ts';
import { randomToken, sha256 } from './crypto.ts';
import { safeNext } from './next.ts';

type FeishuApp = Pick<NonNullable<Config['feishu']>, 'appId' | 'tenantKey'>;
export const FEISHU_JOIN_TTL_SECONDS = 300;
const tokenPattern = /^join-ticket\.[A-Za-z0-9_-]{43}$/;
const expired = () => new HttpError(403, 'join_expired', '首次加入确认已过期，请重新登录。');

export async function issueFeishuJoinTicket(db: Db, app: FeishuApp, profile: ImProfile, next: string): Promise<string> {
  if (!app.appId || !app.tenantKey || profile.tenantKey !== app.tenantKey || !/^ou_[a-zA-Z0-9_-]+$/.test(profile.imUserId)) {
    throw new HttpError(403, 'not_member', '请使用本企业的飞书账号登录。');
  }
  const token = 'join-ticket.' + randomToken(32);
  const now = new Date();
  await db.$transaction([
    db.feishuJoinTicket.deleteMany({ where: { expiresAt: { lte: now } } }),
    db.feishuJoinTicket.create({ data: {
      tokenHash: sha256(token), appId: app.appId, tenantKey: app.tenantKey, openId: profile.imUserId,
      name: profile.name, avatarUrl: profile.avatarUrl, email: profile.email,
      enterpriseEmail: profile.enterpriseEmail, unionId: profile.unionId,
      next: safeNext(next), expiresAt: new Date(now.getTime() + FEISHU_JOIN_TTL_SECONDS * 1000),
    } }),
  ]);
  return token;
}

export async function consumeFeishuJoinTicket(
  db: Db, app: FeishuApp, cookie: string | undefined,
): Promise<{ profile: ImProfile; next: string }> {
  if (!cookie || !tokenPattern.test(cookie) || !app.appId || !app.tenantKey) throw expired();
  const tokenHash = sha256(cookie);
  const row = await db.$transaction(async tx => {
    const where = { tokenHash, appId: app.appId, tenantKey: app.tenantKey, expiresAt: { gt: new Date() } };
    const ticket = await tx.feishuJoinTicket.findFirst({ where });
    if (!ticket) return null;
    const used = await tx.feishuJoinTicket.deleteMany({ where: { ...where, expiresAt: { gt: new Date() } } });
    return used.count === 1 ? ticket : null;
  });
  if (!row) throw expired();
  return {
    next: safeNext(row.next),
    profile: {
      imUserId: row.openId, name: row.name, avatarUrl: row.avatarUrl, email: row.email,
      enterpriseEmail: row.enterpriseEmail, unionId: row.unionId, tenantKey: row.tenantKey,
    },
  };
}

/** Purge abandoned OAuth profiles even when no one subsequently starts a new sign-in. */
export function startFeishuJoinTicketCleanup(db: Db): () => void {
  const cleanup = () => db.feishuJoinTicket.deleteMany({ where: { expiresAt: { lte: new Date() } } })
    .catch(() => console.warn('暂时无法清理过期的飞书加入凭证'));
  void cleanup();
  const timer = setInterval(() => void cleanup(), FEISHU_JOIN_TTL_SECONDS * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
