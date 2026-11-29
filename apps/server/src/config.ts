// 服务端配置，全部来自环境变量。缺省值适合本机开发。

export interface Config {
  port: number;
  publicUrl: string;
  sessionSecret: string;
  /** 开发用的免密登录；生产环境必须关闭。 */
  devLogin: boolean;
  notificationsEnabled: boolean;
  feishu: {
    appId: string;
    appSecret: string;
    /** 只允许这个企业的成员登录；为空时不校验。 */
    tenantKey: string;
  } | null;
  /** 网页构建产物目录；不存在时只提供 API。 */
  webDist: string | null;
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
  return {
    port,
    publicUrl,
    sessionSecret: sessionSecret || 'vspace-dev-secret',
    devLogin,
    notificationsEnabled: bool(env.NOTIFICATIONS_ENABLED, true),
    feishu,
    webDist: env.WEB_DIST ?? null,
  };
}
