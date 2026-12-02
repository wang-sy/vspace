import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { HttpError } from '../http.ts';
import { sha256 } from './crypto.ts';

const endpoints = {
  prod: { issuer: 'https://auth.knoffice.tech', cookie: 'kntech_auth_token' },
  dev: { issuer: 'https://auth.dev.knoffice.tech', cookie: 'kntech_auth_token_dev' },
} as const;

const identifier = z.string().trim().min(1).max(256);
const member = z.object({
  imUserId: identifier,
  subject: identifier.optional(),
  providerUserId: identifier.optional(),
  emailSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  enterpriseEmail: z.string().trim().toLowerCase().email().max(254).optional(),
}).strict();

const roster = z.object({
  members: z.array(member).max(10000),
  emailDomains: z.array(z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/)).default([]),
}).strict();

export type KntechConfig = ReturnType<typeof buildKntechConfig>;

export function buildKntechConfig(env: 'prod' | 'dev', input: unknown) {
  const parsed = roster.safeParse(input);
  if (!parsed.success) throw new Error('KNTech 登录名册格式无效');
  const { members, emailDomains } = parsed.data;
  const registered = new Set<string>();
  for (const m of members) {
    if (m.enterpriseEmail && (!emailDomains.includes(m.enterpriseEmail.split('@')[1]!) || sha256(m.enterpriseEmail) !== m.emailSha256)) {
      throw new Error('KNTech 名册的企业邮箱与已核验的域或摘要不一致');
    }
    if (!m.subject && !m.providerUserId && !(m.emailSha256 && emailDomains.length)) throw new Error('KNTech 成员缺少可验证的身份');
    for (const [kind, value] of Object.entries(m)) {
      if (registered.has(kind + ':' + value)) throw new Error('KNTech 登录名册包含重复身份');
      registered.add(kind + ':' + value);
    }
  }
  return { ...endpoints[env], members, emailDomains, accountPrefix: `kntech:${env}:` };
}

export function loadKntechConfig(env: NodeJS.ProcessEnv, publicUrl: string) {
  const environment = env.AUTH_KNTECH_ENV;
  if (!environment) return null;
  if (environment !== 'prod' && environment !== 'dev') throw new Error('AUTH_KNTECH_ENV 必须为 prod 或 dev');
  const url = new URL(publicUrl);
  const devHost = url.hostname.endsWith('.dev.knoffice.tech');
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.knoffice.tech') || devHost !== (environment === 'dev')) {
    throw new Error('KNTech 登录需要使用同环境的 HTTPS 企业域名');
  }
  if (!env.AUTH_KNTECH_MEMBERS_FILE) return buildKntechConfig(environment, { members: [] });
  const data = readFileSync(env.AUTH_KNTECH_MEMBERS_FILE, 'utf8');
  let input: unknown;
  try { input = JSON.parse(data); } catch { throw new Error('KNTech 登录名册不是有效的 JSON'); }
  return buildKntechConfig(environment, input);
}

const identity = z.object({
  expiresAt: z.string().datetime({ offset: true }),
  user: z.object({
    provider: z.literal('feishu'), sub: identifier, name: z.string().nullish(), providerUserId: identifier.nullish(), email: z.string().nullish(),
  }),
});
const denied = () => new HttpError(403, 'not_member', '当前企业账号未获此工作区授权，请联系管理员核对成员身份。');
const expired = () => new HttpError(401, 'kntech_login', '企业登录已过期，请从企业入口重新登录。');
const unavailable = () => new HttpError(503, 'kntech_unavailable', '企业身份服务暂时不可用，请稍后重试。');

export async function verifyKntechMember(config: KntechConfig, token: string | undefined) {
  if (!token || token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw expired();
  let info: unknown;
  try {
    const response = await fetch(config.issuer + '/api/v1/userinfo', {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401 || response.status === 403) throw expired();
    if (!response.ok) throw unavailable();
    info = await response.json();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw unavailable();
  }
  const parsed = identity.safeParse(info);
  if (!parsed.success) throw denied();
  const { user, expiresAt } = parsed.data;
  const expires = new Date(expiresAt);
  if (expires.getTime() <= Date.now()) throw expired();
  const email = user.email?.trim().toLowerCase();
  const domain = email?.split('@');
  const digest = domain?.length === 2 && domain[0] && config.emailDomains.includes(domain[1]!) ? sha256(email!) : undefined;
  const matches = config.members.filter(m =>
    m.subject === user.sub || (m.providerUserId && m.providerUserId === user.providerUserId) || (m.emailSha256 && m.emailSha256 === digest),
  );
  const [matched] = matches;
  if (matches.length > 1 || (matched?.subject && matched.subject !== user.sub) ||
      (matched?.providerUserId && matched.providerUserId !== user.providerUserId)) throw denied();

  // Keep historical bindings. A new account uses the issuer's stable subject, independent of email and display name.
  return {
    imUserId: matched?.imUserId ?? config.accountPrefix + sha256(user.sub),
    providerUserId: user.providerUserId,
    emailSha256: digest,
    email,
    name: user.name?.trim() || email || user.sub,
    expires,
  };
}
