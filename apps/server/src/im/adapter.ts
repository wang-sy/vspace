// 即时通讯平台适配层。登录和通知只依赖这个接口，换平台时新增一个实现即可。

export interface ImProfile {
  imUserId: string;
  name: string;
  avatarUrl: string | null;
  email: string | null;
  enterpriseEmail?: string | null;
  unionId?: string | null;
  tenantKey: string | null;
}

export interface ImMessage {
  title: string;
  /** 正文若干行纯文本。 */
  lines: string[];
  link: { text: string; url: string } | null;
  agentLink?: { text: string; url: string };
  agentPrompt?: string;
}

/** Provider returned a definite rejection; no membership change was accepted. */
export class ImRequestRejected extends Error {}

export interface ImAdapter {
  readonly name: string;
  /** 是否能用来登录（配置了应用凭证）。 */
  readonly canLogin: boolean;
  lookupOpenIdsByEmail?(emails: string[]): Promise<Map<string, string>>;
  authorizeUrl(redirectUri: string, state: string, dedicated?: boolean): string;
  exchangeCode(code: string, redirectUri: string): Promise<ImProfile>;
  isTeamMember(profile: ImProfile): boolean;
  sendDirect(imUserId: string, message: ImMessage, idempotencyKey?: string): Promise<void>;
  sendToChat(chatId: string, message: ImMessage, idempotencyKey?: string): Promise<void>;
  createChat?(name: string, requestId: string): Promise<string>;
  isInChat?(chatId: string): Promise<boolean>;
  isInternalPrivateChat?(chatId: string): Promise<boolean>;
  inspectChat?(chatId: string): Promise<{ internalPrivate: boolean; approvalRequired?: boolean }>;
  missingChatMembers?(chatId: string, openIds: string[]): Promise<string[]>;
  inviteToChat?(chatId: string, openIds: string[]): Promise<{ failed: string[]; pending: string[] }>;
}

/** 未配置飞书时使用。通知 worker 不会用该适配器消费真实队列。 */
export class NoopAdapter implements ImAdapter {
  readonly name: string = 'noop';
  readonly canLogin = false;
  readonly sent: { to: string; message: ImMessage }[] = [];

  authorizeUrl(): string {
    throw new Error('未配置飞书应用，无法使用飞书登录');
  }

  async exchangeCode(): Promise<ImProfile> {
    throw new Error('未配置飞书应用，无法使用飞书登录');
  }

  isTeamMember(): boolean {
    return true;
  }

  async sendDirect(imUserId: string, message: ImMessage): Promise<void> {
    this.sent.push({ to: `user:${imUserId}`, message });
  }

  async sendToChat(chatId: string, message: ImMessage): Promise<void> {
    this.sent.push({ to: `chat:${chatId}`, message });
  }
}
