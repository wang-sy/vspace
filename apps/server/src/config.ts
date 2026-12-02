// 服务端配置，全部来自环境变量。缺省值适合本机开发。

import { fileURLToPath } from 'node:url';
import { loadKntechConfig, type KntechConfig } from './auth/kntech.ts';

export interface Config {
  kntech: KntechConfig | null;
  host: string;
  port: number;
  publicUrl: string;
  sessionSecret: string;
  /** 开发用的免密登录；生产环境必须关闭。 */
  devLogin: boolean;
  dedicatedFeishuLogin: boolean;
  pilotFeishuLogin: boolean;
  notificationsEnabled: boolean;
  historyImportTokenId: string | null;
  feishu: {
    appId: string;
    appSecret: string;
    /** 只允许这个企业的成员登录；为空时不校验。 */
    tenantKey: string;
  } | null;
  /** 网页构建产物目录；不存在时只提供 API。 */
  webDist: string | null;
  avatarDir: string;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 8787);
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  const production = env.NODE_ENV === 'production';
  const sessionSecret = env.SESSION_SECRET || '';
  if (production && sessionSecret.length < 16) {
    throw new Error('生产环境必须设置 SESSION_SECRET（至少 16 个字符）');
  }
  const devLogin = bool(env.AUTH_DEV_LOGIN, !production);
  if (production && devLogin) {
    throw new Error('生产环境不能开启 AUTH_DEV_LOGIN');
  }
  const feishu =
    env.FEISHU_APP_ID && env.FEISHU_APP_SECRET
      ? {
          appId: env.FEISHU_APP_ID,
          appSecret: env.FEISHU_APP_SECRET,
          tenantKey: env.FEISHU_TENANT_KEY || '',
        }
      : null;
  const dedicatedFeishuLogin = bool(env.VSPACE_FEISHU_LOGIN, false);
  if (dedicatedFeishuLogin && !feishu?.tenantKey.trim()) {
    throw new Error('VSPACE_FEISHU_LOGIN 需要设置 FEISHU_APP_ID、FEISHU_APP_SECRET 和 FEISHU_TENANT_KEY');
  }
  const pilotAppId = env.VSPACE_FEISHU_LOGIN_PILOT_APP_ID?.trim();
  if (pilotAppId && (!feishu?.tenantKey.trim() || feishu.appId !== pilotAppId)) {
    throw new Error('试点应用必须与 FEISHU_APP_ID 一致，并配置 FEISHU_APP_SECRET 和 FEISHU_TENANT_KEY');
  }
  return {
    kntech: loadKntechConfig(env, publicUrl),
    host: env.HOST || '127.0.0.1',
    port,
    publicUrl,
    sessionSecret: sessionSecret || 'vspace-dev-secret',
    devLogin,
    dedicatedFeishuLogin,
    pilotFeishuLogin: !!pilotAppId,
    notificationsEnabled: bool(env.NOTIFICATIONS_ENABLED, true),
    historyImportTokenId: env.VSPACE_HISTORY_IMPORT_TOKEN_ID || null,
    feishu,
    webDist: env.WEB_DIST ?? null,
    avatarDir: env.VSPACE_AVATAR_DIR || fileURLToPath(new URL('../../../data/avatars', import.meta.url)),
  };
}
