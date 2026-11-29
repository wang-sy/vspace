// 飞书实现：网页登录（OAuth 授权码）与机器人消息。
import type { ImAdapter, ImMessage, ImProfile } from './adapter.ts';

const OPEN_API = 'https://open.feishu.cn/open-apis';
const ACCOUNTS = 'https://accounts.feishu.cn/open-apis';

interface FeishuOptions {
  appId: string;
  appSecret: string;
  tenantKey: string;
}

interface FeishuEnvelope<T> {
  code: number;
  msg?: string;
  data?: T;
}

async function call<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => null)) as (FeishuEnvelope<T> & Record<string, unknown>) | null;
  if (!res.ok || !body || (typeof body.code === 'number' && body.code !== 0)) {
    const message = body?.msg ?? body?.error_description ?? res.statusText;
    throw new Error(`飞书接口出错（${res.status}）：${String(message)}`);
  }
  return (body.data ?? body) as T;
}

export class FeishuAdapter implements ImAdapter {
  readonly name = 'feishu';
  readonly canLogin = true;
  private tenantToken: { value: string; expiresAt: number } | null = null;

  constructor(private readonly options: FeishuOptions) {}

  authorizeUrl(redirectUri: string, state: string): string {
    const url = new URL(`${ACCOUNTS}/authen/v1/authorize`);
    url.searchParams.set('client_id', this.options.appId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string, redirectUri: string): Promise<ImProfile> {
    const token = await call<{ access_token: string }>(`${OPEN_API}/authen/v2/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: this.options.appId,
        client_secret: this.options.appSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const info = await call<{
      open_id: string;
      name: string;
      avatar_url?: string;
      email?: string;
      enterprise_email?: string;
      tenant_key?: string;
    }>(`${OPEN_API}/authen/v1/user_info`, {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    return {
      imUserId: info.open_id,
      name: info.name,
      avatarUrl: info.avatar_url ?? null,
      email: info.enterprise_email || info.email || null,
      tenantKey: info.tenant_key ?? null,
    };
  }

  isTeamMember(profile: ImProfile): boolean {
    return !this.options.tenantKey || profile.tenantKey === this.options.tenantKey;
  }

  async sendDirect(imUserId: string, message: ImMessage): Promise<void> {
    await this.send('open_id', imUserId, message);
  }

  async sendToChat(chatId: string, message: ImMessage): Promise<void> {
    await this.send('chat_id', chatId, message);
  }

  private async send(receiveIdType: 'open_id' | 'chat_id', receiveId: string, message: ImMessage) {
    const content: { tag: string; text: string; href?: string }[][] = message.lines.map((line) => [
      { tag: 'text', text: line },
    ]);
    if (message.link) content.push([{ tag: 'a', text: message.link.text, href: message.link.url }]);
    await call(`${OPEN_API}/im/v1/messages?receive_id_type=${receiveIdType}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        authorization: `Bearer ${await this.tenantAccessToken()}`,
      },
      body: JSON.stringify({
        receive_id: receiveId,
        msg_type: 'post',
        content: JSON.stringify({ zh_cn: { title: message.title, content } }),
      }),
    });
  }

  private async tenantAccessToken(): Promise<string> {
    if (this.tenantToken && this.tenantToken.expiresAt > Date.now() + 60_000) {
      return this.tenantToken.value;
    }
    const res = await fetch(`${OPEN_API}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: this.options.appId, app_secret: this.options.appSecret }),
    });
    const body = (await res.json()) as { code: number; msg: string; tenant_access_token: string; expire: number };
    if (body.code !== 0) throw new Error(`获取飞书 tenant_access_token 失败：${body.msg}`);
    this.tenantToken = { value: body.tenant_access_token, expiresAt: Date.now() + body.expire * 1000 };
    return body.tenant_access_token;
  }
}
