import type { Deps } from '../http.ts';
import { sha256 } from '../auth/crypto.ts';

/** Resolve addresses for the currently configured Feishu application and tenant only. */
export async function resolveFeishuRecipients(
  deps: Pick<Deps, 'db' | 'config' | 'im'>,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const app = deps.config.feishu;
  if (!app || !userIds.length) return found;
  const ids = [...new Set(userIds)];
  const bindings = await deps.db.feishuIdentity.findMany({
    where: { appId: app.appId, userId: { in: ids } },
    select: { userId: true, openId: true, tenantKey: true },
  });
  const boundIds = new Set(bindings.map(row => row.userId));
  for (const row of bindings) {
    if (!app.tenantKey || row.tenantKey === app.tenantKey) found.set(row.userId, row.openId);
  }

  // Before a roster member's first login we can independently match its pinned
  // enterprise email with this app's directory. Never reuse another app's open_id.
  const roster = deps.config.kntech;
  if (!roster?.members.length || !deps.im.lookupOpenIdsByEmail || boundIds.size === ids.length) return found;
  const users = await deps.db.user.findMany({
    where: { id: { in: ids.filter(id => !boundIds.has(id)) } },
    select: { id: true, imUserId: true, email: true },
  });
  const expected = new Map(roster.members.map(m => [m.imUserId, m]));
  const verified = new Map<string, string>();
  for (const user of users) {
    const member = expected.get(user.imUserId);
    const email = member?.enterpriseEmail ?? user.email?.trim().toLowerCase();
    if (!email || member?.emailSha256 !== sha256(email)) continue;
    if (roster.emailDomains.includes(email.split('@')[1] ?? '')) verified.set(email, user.id);
  }
  if (!verified.size) return found;
  let mapped: Map<string, string>;
  try {
    mapped = await deps.im.lookupOpenIdsByEmail([...verified.keys()]);
  } catch {
    // A temporary directory outage must not block users with verified bindings.
    return found;
  }
  const claimed = await deps.db.feishuIdentity.findMany({
    where: { appId: app.appId, openId: { in: [...mapped.values()] } },
    select: { userId: true, openId: true, tenantKey: true },
  });
  const owners = new Map(claimed.map(b => [b.openId, b]));
  const used = new Set<string>();
  const duplicates = new Set<string>();
  for (const openId of mapped.values()) {
    if (used.has(openId)) duplicates.add(openId);
    used.add(openId);
  }
  for (const [email, userId] of verified) {
    const openId = mapped.get(email);
    if (!openId || duplicates.has(openId)) continue;
    const owner = owners.get(openId);
    if (owner && (owner.userId !== userId || (app.tenantKey && owner.tenantKey !== app.tenantKey))) continue;
    found.set(userId, openId);
  }
  return found;
}
