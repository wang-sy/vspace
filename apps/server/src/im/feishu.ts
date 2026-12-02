// 飞书实现：网页登录（OAuth 授权码）与机器人消息。
import { ImRequestRejected, type ImAdapter, type ImMessage, type ImProfile } from './adapter.ts';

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
    const detail = `飞书接口出错（${res.status}）：${String(message)}`;
    if (res.status < 500 && typeof body?.code === 'number' && body.code !== 0) throw new ImRequestRejected(detail);
    throw new Error(detail);
  }
  return (body.data ?? body) as T;
}

export function notificationContent(message: ImMessage) {
  if (!message.link) {
    const content = message.lines.map(text => [{ tag: 'text', text }]);
    return { msg_type: 'post', content: JSON.stringify({ zh_cn: { title: message.title, content } }) };
  }

  const detail = { tag: 'button', type: 'primary', text: { tag: 'plain_text', content: message.link.text }, url: message.link.url };
  // Feishu exposes “复制链接” on rich-text links. A URL button only opens its target.
  const agent = message.agentLink;
  const copyLink = agent && {
    tag: 'markdown',
    content: `[${agent.text}](${agent.url.replace(/[()]/g, c => c === '(' ? '%28' : '%29')}) · 右键复制链接`,
  };
  const card = {
    config: { update_multi: true },
    header: { title: { tag: 'plain_text', content: message.title } },
    elements: [
      ...(message.lines.length ? [{ tag: 'div', text: { tag: 'plain_text', content: message.lines.join('\n') } }] : []),
      { tag: 'action', layout: 'flow', actions: [detail] },
      ...(copyLink ? [copyLink] : []),
    ],
  };
  return { msg_type: 'interactive', content: JSON.stringify(card) };
}

export class FeishuAdapter implements ImAdapter {
  readonly name = 'feishu';
  readonly canLogin = true;
  private tenantToken: { value: string; expiresAt: number } | null = null;

  constructor(private readonly options: FeishuOptions) {}

  authorizeUrl(redirectUri: string, state: string, dedicated = false): string {
    const url = new URL(`${ACCOUNTS}/authen/v1/authorize`);
    url.searchParams.set('client_id', this.options.appId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    if (dedicated) {
      url.searchParams.set('scope', 'contact:user.email:readonly');
      url.searchParams.set('target_tenant', this.options.tenantKey);
    }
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
      union_id?: string;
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
      enterpriseEmail: info.enterprise_email ?? null,
      unionId: info.union_id ?? null,
      tenantKey: info.tenant_key ?? null,
    };
  }

  isTeamMember(profile: ImProfile): boolean {
    return !this.options.tenantKey || profile.tenantKey === this.options.tenantKey;
  }

  async lookupOpenIdsByEmail(emails: string[]): Promise<Map<string, string>> {
    const addresses = [...new Set(emails.map(email => email.trim().toLowerCase()).filter(Boolean))];
    const found = new Map<string, string>();
    for (let start = 0; start < addresses.length; start += 50) {
      const batch = addresses.slice(start, start + 50);
      const result = await call<{ user_list?: { email?: string; user_id?: string; status?: { is_resigned?: boolean; is_frozen?: boolean; is_exited?: boolean } }[] }>(
        OPEN_API + '/contact/v3/users/batch_get_id?user_id_type=open_id',
        {
          method: 'POST',
          headers: { authorization: 'Bearer ' + await this.tenantAccessToken(), 'content-type': 'application/json' },
          body: JSON.stringify({ emails: batch, include_resigned: false }),
          signal: AbortSignal.timeout(10000),
        },
      );
      for (const user of result.user_list ?? []) {
        const email = user.email?.trim().toLowerCase();
        if (email && batch.includes(email) && user.user_id?.startsWith('ou_') &&
            !user.status?.is_resigned && !user.status?.is_frozen && !user.status?.is_exited) found.set(email, user.user_id);
      }
    }
    return found;
  }

  async sendDirect(imUserId: string, message: ImMessage, idempotencyKey?: string): Promise<void> {
    await this.send('open_id', imUserId, message, idempotencyKey);
  }

  async sendToChat(chatId: string, message: ImMessage, idempotencyKey?: string): Promise<void> {
    await this.send('chat_id', chatId, message, idempotencyKey);
  }

  private async chatRequest<T>(path: string, body?: object): Promise<T> {
    return call<T>(OPEN_API + '/im/v1/chats' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + await this.tenantAccessToken(),
        'content-type': 'application/json; charset=utf-8',
      },
      signal: AbortSignal.timeout(15_000),
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  async createChat(name: string, requestId: string): Promise<string> {
    const params = new URLSearchParams({ user_id_type: 'open_id', uuid: requestId });
    const chat = await this.chatRequest<{ chat_id: string }>('?' + params, {
      name: Array.from(name).slice(0, 60).join(''), chat_type: 'private', chat_mode: 'group',
    });
    if (!/^oc_[a-zA-Z0-9_-]+$/.test(chat.chat_id)) throw new Error('飞书未返回有效群 ID');
    return chat.chat_id;
  }

  async isInChat(chatId: string): Promise<boolean> {
    const result = await this.chatRequest<{ is_in_chat: boolean }>('/' + encodeURIComponent(chatId) + '/members/is_in_chat');
    return result.is_in_chat === true;
  }

  async isInternalPrivateChat(chatId: string): Promise<boolean> {
    return (await this.inspectChat(chatId)).internalPrivate;
  }

  async inspectChat(chatId: string) {
    const chat = await this.chatRequest<{
      external?: boolean; chat_type?: string; chat_mode?: string; tenant_key?: string; membership_approval?: string;
    }>('/' + encodeURIComponent(chatId));
    const internalPrivate = !!this.options.tenantKey && chat.tenant_key === this.options.tenantKey && chat.external === false &&
      chat.chat_type === 'private' && (chat.chat_mode === 'group' || chat.chat_mode === 'topic');
    const approvalRequired = chat.membership_approval === 'approval_required' ? true :
      chat.membership_approval === 'no_approval_required' ? false : undefined;
    return { internalPrivate, approvalRequired };
  }

  async missingChatMembers(chatId: string, openIds: string[]): Promise<string[]> {
    const missing = new Set(openIds);
    const params = new URLSearchParams({ member_id_type: 'open_id', page_size: '100' });
    const seen = new Set<string>();
    while (missing.size) {
      const page = await this.chatRequest<{ items?: { member_id: string }[]; has_more: boolean; page_token?: string }>(
        '/' + encodeURIComponent(chatId) + '/members?' + params,
      );
      for (const item of page.items ?? []) missing.delete(item.member_id);
      if (page.has_more === false) break;
      if (!page.page_token || seen.has(page.page_token)) throw new Error('无法确认飞书群成员列表');
      seen.add(page.page_token);
      params.set('page_token', page.page_token);
    }
    return [...missing];
  }

  async inviteToChat(chatId: string, openIds: string[]): Promise<{ failed: string[]; pending: string[] }> {
    const result = await this.chatRequest<{
      invalid_id_list?: string[]; not_existed_id_list?: string[]; pending_approval_id_list?: string[];
    }>('/' + encodeURIComponent(chatId) + '/members?member_id_type=open_id&succeed_type=1', { id_list: openIds });
    return {
      failed: [...(result.invalid_id_list ?? []), ...(result.not_existed_id_list ?? [])],
      pending: result.pending_approval_id_list ?? [],
    };
  }

  private async send(receiveIdType: 'open_id' | 'chat_id', receiveId: string, message: ImMessage, idempotencyKey?: string) {
    const receipt = await call<{ message_id?: string }>(`${OPEN_API}/im/v1/messages?receive_id_type=${receiveIdType}`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'content-type': 'application/json; charset=utf-8',
        authorization: `Bearer ${await this.tenantAccessToken()}`,
      },
      body: JSON.stringify({
        receive_id: receiveId,
        uuid: idempotencyKey,
        ...notificationContent(message),
      }),
    });
    if (idempotencyKey && receipt.message_id) {
      console.info(JSON.stringify({ deliveryId: idempotencyKey, messageId: receipt.message_id }));
    }
  }

  private async tenantAccessToken(): Promise<string> {
    if (this.tenantToken && this.tenantToken.expiresAt > Date.now() + 60_000) {
      return this.tenantToken.value;
    }
    const res = await fetch(`${OPEN_API}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: this.options.appId, app_secret: this.options.appSecret }),
    });
    const body = (await res.json()) as { code: number; msg: string; tenant_access_token: string; expire: number };
    if (body.code !== 0) throw new Error(`获取飞书 tenant_access_token 失败：${body.msg}`);
    this.tenantToken = { value: body.tenant_access_token, expiresAt: Date.now() + body.expire * 1000 };
    return body.tenant_access_token;
  }
}
