import type { Me } from '../contracts/dto.ts';
import type { UpdateSettingsInput } from '../contracts/inputs.ts';
import type { Db } from '../db.ts';
import type { Ctx } from './context.ts';
import { invalid, notFound } from './errors.ts';

export interface IdentityProfile {
  imUserId: string;
  name: string;
  avatarUrl?: string | null;
  email?: string | null;
  tenantKey?: string | null;
}

/** 登录时按 IM 用户 ID 新建或更新用户，名字、头像、邮箱同步自 IM。 */
export async function upsertUser(db: Pick<Db, 'user'>, profile: IdentityProfile) {
  const data = {
    name: profile.name,
    avatarUrl: profile.avatarUrl ?? null,
    email: profile.email ?? null,
    tenantKey: profile.tenantKey ?? null,
  };
  return db.user.upsert({
    where: { imUserId: profile.imUserId },
    create: { imUserId: profile.imUserId, ...data },
    update: data,
  });
}

export async function getMe(ctx: Ctx): Promise<Me> {
  const user = await ctx.db.user.findUnique({ where: { id: ctx.actor.userId } });
  if (!user) throw notFound('用户');
  return {
    id: user.id,
    name: user.name,
    avatarUrl: user.avatarUrl,
    email: user.email,
    timezone: user.timezone,
    notifyEnabled: user.notifyEnabled,
  };
}

export async function updateSettings(ctx: Ctx, input: UpdateSettingsInput): Promise<Me> {
  if (input.timezone === undefined && input.notifyEnabled === undefined) throw invalid('请指定时区或飞书通知偏好');
  if (input.timezone !== undefined) {
    try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }); }
    catch { throw invalid('时区无效，例如 Asia/Shanghai'); }
  }
  await ctx.db.user.update({ where: { id: ctx.actor.userId }, data: input });
  return getMe(ctx);
}

export async function listMemberRoles(ctx: Ctx) {
  const roles = await ctx.db.member.findMany({
    where: { role: { not: null } }, distinct: ['role'], select: { role: true }, orderBy: { role: 'asc' },
  });
  return roles.flatMap(({ role }) => role ? [role] : []);
}
