import { randomUUID } from 'node:crypto';
import type { Database } from '@vspace/core';

type Node = NonNullable<Awaited<ReturnType<Database['client']['node']['findUnique']>>>;
type Comment = NonNullable<Awaited<ReturnType<Database['client']['comment']['findUnique']>>>;
export interface IMMessage {
  title: string;
  content: string;
  url: string;
  idempotencyKey: string;
}
export interface IMAdapter {
  sendDirect(openId: string, message: IMMessage): Promise<void>;
  sendToChat(chatId: string, message: IMMessage): Promise<void>;
}
export class NullIMAdapter implements IMAdapter {
  async sendDirect() {}
  async sendToChat() {}
}
export class FeishuIMAdapter implements IMAdapter {
  private cached?: { token: string; expiresAt: number };
  private pending?: Promise<string>;
  constructor(
    private appId: string,
    private appSecret: string,
    private request: typeof fetch = fetch,
  ) {}
  async tenantAccessToken(): Promise<string> {
    if (this.cached && this.cached.expiresAt > Date.now()) return this.cached.token;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const response = await this.request(
        'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret }),
        },
      );
      const body = (await response.json()) as {
        code?: number;
        tenant_access_token?: string;
        expire?: number;
      };
      if (!response.ok || body.code !== 0 || !body.tenant_access_token)
        throw new Error('Feishu tenant token request failed');
      this.cached = {
        token: body.tenant_access_token,
        expiresAt: Date.now() + Math.max(1, (body.expire ?? 7200) - 120) * 1000,
      };
      return this.cached.token;
    })();
    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }
  private async send(kind: 'open_id' | 'chat_id', recipient: string, message: IMMessage) {
    const token = await this.tenantAccessToken();
    const card = {
      config: { wide_screen_mode: true },
      header: { title: { tag: 'plain_text', content: message.title } },
      elements: [
        { tag: 'div', text: { tag: 'plain_text', content: message.content } },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '查看详情' },
              type: 'default',
              url: message.url,
            },
          ],
        },
      ],
    };
    const response = await this.request(
      `https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=${kind}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receive_id: recipient,
          msg_type: 'interactive',
          content: JSON.stringify(card),
          uuid: message.idempotencyKey,
        }),
      },
    );
    const body = (await response.json()) as { code?: number };
    if (!response.ok || body.code !== 0) {
      if (body.code === 99991663 || body.code === 99991664) this.cached = undefined;
      throw new Error('Feishu message request failed');
    }
  }
  async sendDirect(id: string, m: IMMessage) {
    await this.send('open_id', id, m);
  }
  async sendToChat(id: string, m: IMMessage) {
    await this.send('chat_id', id, m);
  }
}
export function createIMAdapter(): IMAdapter {
  return process.env.FEISHU_APP_ID && process.env.FEISHU_APP_SECRET
    ? new FeishuIMAdapter(process.env.FEISHU_APP_ID, process.env.FEISHU_APP_SECRET)
    : new NullIMAdapter();
}
const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];
export async function recipients(db: Database, c: Comment, n: Node) {
  const payload = (
    c.payload && typeof c.payload === 'object' && !Array.isArray(c.payload) ? c.payload : {}
  ) as Record<string, unknown>;
  const actor = c.system ? String(payload.actor || c.createdBy) : c.authorId;
  const users = new Set<string>(strings(c.mentions));
  const req =
    n.kind === 'task' && n.requirementId
      ? await db.client.node.findUnique({ where: { id: n.requirementId } })
      : null;
  const topicId = n.kind === 'topic' ? n.id : req?.topicId || n.topicId;
  const topic = topicId ? await db.client.node.findUnique({ where: { id: topicId } }) : null;
  const field = payload.field,
    value = payload.newValue;
  if (c.system && n.kind === 'task' && field === 'status' && value === '待验收') {
    if (n.reviewerId) users.add(n.reviewerId);
    else if (req?.ownerId) users.add(req.ownerId);
  }
  if (c.system && n.kind === 'task' && field === 'assigneeId' && typeof value === 'string')
    users.add(value);
  if (c.system && n.kind === 'requirement' && field === 'participantIds') {
    const old = new Set(strings(payload.oldValue));
    for (const id of strings(value)) if (!old.has(id)) users.add(id);
  }
  if (c.system && field === 'blocked' && value === true) {
    if (n.kind === 'requirement' && n.ownerId) users.add(n.ownerId);
    if (n.kind === 'task') {
      if (n.assigneeId) users.add(n.assigneeId);
      const owner = req?.ownerId || (!req ? topic?.ownerId : null);
      if (owner) users.add(owner);
    }
  }
  if (c.parentId) {
    const thread = await db.client.comment.findMany({
      where: {
        OR: [{ id: c.parentId }, { parentId: c.parentId }],
        createdAt: { lte: c.createdAt },
      },
    });
    for (const item of thread) if (item.id !== c.id && !item.system) users.add(item.authorId);
  } else if (!c.system) {
    const owner = n.kind === 'task' ? n.assigneeId : n.ownerId;
    if (owner) users.add(owner);
  }
  if (c.decision) {
    const owner = n.kind === 'task' ? n.assigneeId : n.ownerId;
    if (owner) users.add(owner);
    for (const id of strings(n.participantIds)) users.add(id);
  }
  users.delete(actor);
  users.delete('system');
  const people = await db.client.user.findMany({
    where: { OR: [{ id: { in: [...users] } }, { imId: { in: [...users] } }] },
  });
  const actorUser = await db.client.user.findUnique({ where: { id: actor } });
  const openIds = [
    ...new Set(
      people
        .filter((p) => p.notificationsEnabled && p.id !== actor && p.imId !== actorUser?.imId)
        .map((p) => p.imId),
    ),
  ];
  const chat = n.chatId || req?.chatId || topic?.chatId;
  return { openIds, chats: chat && (c.decision || (c.system && field === 'status')) ? [chat] : [] };
}
export class OutboxWorker {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = true;
  constructor(
    private db: Database,
    private adapter: IMAdapter,
    private baseUrl: string,
    private intervalMs = 5000,
  ) {}
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }
  private schedule(ms: number) {
    if (!this.stopped)
      this.timer = setTimeout(() => {
        this.running = this.poll()
          .catch(() => {})
          .finally(() => {
            this.running = undefined;
            this.schedule(this.intervalMs);
          });
      }, ms);
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
  async poll() {
    const now = new Date();
    const rows = await this.db.client.outbox.findMany({
      where: {
        deliveredAt: null,
        AND: [
          { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
          { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 25,
    });
    for (const row of rows) {
      const claimed = await this.db.client.outbox.updateMany({
        where: {
          id: row.id,
          deliveredAt: null,
          OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
        },
        data: { leaseUntil: new Date(Date.now() + 120000) },
      });
      if (!claimed.count) continue;
      try {
        await this.deliver(row.id, row.commentId);
        await this.db.client.outbox.update({
          where: { id: row.id },
          data: { deliveredAt: new Date(), leaseUntil: null },
        });
      } catch {
        const attempts = row.attempts + 1;
        await this.db.client.outbox.update({
          where: { id: row.id },
          data: {
            attempts,
            nextAttemptAt: new Date(
              Date.now() + Math.min(3600000, 1000 * 2 ** Math.min(attempts, 12)),
            ),
            leaseUntil: null,
          },
        });
      }
    }
  }
  private async deliver(outboxId: string, commentId: string) {
    const c = await this.db.client.comment.findUnique({ where: { id: commentId } });
    if (!c) throw new Error('Missing comment');
    const n = await this.db.client.node.findUnique({ where: { id: c.nodeId } });
    if (!n) throw new Error('Missing node');
    const event = await this.db.client.outbox.findUniqueOrThrow({ where: { id: outboxId } });
    if (!event.plannedAt) {
      const targets = await recipients(this.db, c, n);
      await this.db.client.$transaction(async (tx) => {
        for (const [kind, ids] of [
          ['direct', targets.openIds],
          ['chat', targets.chats],
        ] as const)
          for (const recipient of ids) {
            await tx.notificationDelivery.upsert({
              where: { outboxId_kind_recipient: { outboxId, kind, recipient } },
              create: { id: randomUUID(), outboxId, kind, recipient },
              update: {},
            });
          }
        await tx.outbox.update({ where: { id: outboxId }, data: { plannedAt: new Date() } });
      });
    }
    const pending = await this.db.client.notificationDelivery.findMany({
      where: { outboxId, deliveredAt: null },
      orderBy: { kind: 'desc' },
    });
    for (const delivery of pending) {
      const paths: Record<string, string> = {
        topic: 'topic',
        requirement: 'requirement',
        task: 'task',
        idea: 'idea',
      };
      const message = {
        title: n.title,
        content: c.retracted ? '评论已撤回' : c.content,
        url: `${this.baseUrl.replace(/\/$/, '')}/${paths[n.kind]}/${n.id}`,
        idempotencyKey: delivery.id,
      };
      if (delivery.kind === 'direct') await this.adapter.sendDirect(delivery.recipient, message);
      else await this.adapter.sendToChat(delivery.recipient, message);
      await this.db.client.notificationDelivery.update({
        where: { id: delivery.id },
        data: { deliveredAt: new Date() },
      });
    }
  }
}
