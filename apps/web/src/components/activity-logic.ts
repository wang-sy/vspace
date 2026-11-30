export interface ActivityItem { id: string; businessActivityAt?: string | null; manualActivityAt?: string | null; status: string; lastEvidencedAt?: string | null }
const DAY = 86400000;
export function activityGroup(at: string | null | undefined, now = Date.now()): string {
  if (!at || !Number.isFinite(Date.parse(at))) return '时间待核实';
  const days = now - Date.parse(at);
  if (days < 7 * DAY) return '近 7 天';
  if (days < 30 * DAY) return '近 30 天';
  return `更早 · ${new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit'}).format(new Date(at))}`;
}
export function activityOrder<T extends ActivityItem>(items: T[], now = Date.now()): T[] {
  return [...items].sort((a, b) => {
    const aa = verifiedActivity(a), bb = verifiedActivity(b);
    const ga = activityGroup(aa, now), gb = activityGroup(bb, now);
    const rank = (g: string) => g === '近 7 天' ? 0 : g === '近 30 天' ? 1 : g === '时间待核实' ? 3 : 2;
    return rank(ga) - rank(gb) || (rank(ga) === 2 ? gb.localeCompare(ga) : 0) || Number(!!b.manualActivityAt) - Number(!!a.manualActivityAt) || (bb ?? '').localeCompare(aa ?? '') || a.id.localeCompare(b.id);
  });
}
export function staleLabel(item: ActivityItem, now = Date.now()): string | null {
  if (!['in_progress', 'reviewing'].includes(item.status) || !item.businessActivityAt || now - Date.parse(item.businessActivityAt) < 30 * DAY) return null;
  const date = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(item.businessActivityAt));
  return `当前状态待确认 · 最后有证活动 @${date}`;
}

export type OverviewActivity = ActivityItem & { lastEvidencedAt?: string | null; lastEvidenceKind?: string | null };
export function verifiedActivity(item: OverviewActivity) { return [item.manualActivityAt, item.lastEvidencedAt].filter((v): v is string => !!v && Number.isFinite(Date.parse(v))).sort().at(-1) ?? null; }
export function overviewGroups<T extends OverviewActivity>(items: T[], now = Date.now()) {
  const recent: T[] = [], month: T[] = [], stale: T[] = [];
  for (const item of items) {
    if (['done', 'cancelled'].includes(item.status)) continue;
    const at = verifiedActivity(item), age = at ? now - Date.parse(at) : Infinity;
    if (age < 7 * DAY) recent.push(item);
    else if (age < 30 * DAY) month.push(item);
    else if (['in_progress', 'reviewing', 'ready', 'rolling_out', 'to_review'].includes(item.status)) stale.push(item);
  }
  const order = (a:T,b:T) => (verifiedActivity(b) ?? '').localeCompare(verifiedActivity(a) ?? '') || a.id.localeCompare(b.id);
  return { recent: recent.sort(order), month: month.sort(order), stale: stale.sort(order) };
}
export function progressPhrase(item: OverviewActivity) {
  if (item.manualActivityAt && (!item.lastEvidencedAt || item.manualActivityAt >= item.lastEvidencedAt)) return '人工跟进';
  return ({ git_merge: 'MR 合并', feishu_msg: '群内消息', ticket: '工单', doc: '文档' } as Record<string,string>)[item.lastEvidenceKind ?? ''] ?? '来源记录';
}
export function shortActivityDate(at: string, now = Date.now()) {
  const days = Math.floor((now - Date.parse(at)) / DAY);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  return new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', month:'long', day:'numeric'}).format(new Date(at));
}
