import type { MemberRef, RequirementSummary, TaskSummary } from '@vspace/core/contracts';

export const isActiveRequirement = (r: RequirementSummary) => ['in_progress', 'reviewing', 'ready', 'rolling_out'].includes(r.status) || (r.status === 'paused' && !!r.actualStartAt);
export const isPendingRequirement = (r: RequirementSummary) => ['backlog', 'planned'].includes(r.status) || (r.status === 'paused' && !r.actualStartAt);
// A missing historical close date is unknown, not evidence that the item is old.
export const isRecentlyClosed = (closedAt: string | null, now = Date.now()) => !closedAt || now - new Date(closedAt).getTime() <= 7 * 86400000;
export const isRecentlyClosedGantt = (closedAt: string | null, now = Date.now()) => !closedAt || now - new Date(closedAt).getTime() <= 14 * 86400000;
export function cardTasks(tasks: TaskSummary[], parentClosed: boolean) {
  return { open: parentClosed ? [] : tasks.filter((t) => !['done', 'cancelled'].includes(t.status)), finished: tasks.filter((t) => ['done', 'cancelled'].includes(t.status)) };
}
const roleOrder = ['产品', '设计', '前端', '后端', '测试'];
const roleCompare = (a: MemberRef, b: MemberRef) => {
  const rank = (role: string | null) => { const i = roleOrder.indexOf(role ?? ''); return i < 0 ? roleOrder.length : i; };
  return rank(a.role) - rank(b.role) || (a.role ?? '').localeCompare(b.role ?? '', 'zh') || a.user.name.localeCompare(b.user.name, 'zh');
};
export function followers(r: RequirementSummary, tasks: TaskSummary[]): MemberRef[] {
  const owners = r.members.filter(m => m.duty === 'owner').sort(roleCompare);
  const seen = new Set(owners.map(m => m.user.id));
  const candidates = tasks.filter(t => t.requirement?.id === r.id && !['done', 'cancelled'].includes(t.status)).flatMap(t => t.members.filter(m => m.duty === 'owner')).sort(roleCompare);
  return [...owners, ...candidates.filter(m => { if (seen.has(m.user.id)) return false; seen.add(m.user.id); return true; })];
}
export function followerGroups(requirements: RequirementSummary[], tasks: TaskSummary[]) {
  const byId = new Map<string, MemberRef>();
  for (const r of requirements) for (const m of followers(r, tasks)) if (!byId.has(m.user.id)) byId.set(m.user.id, m);
  const groups = new Map<string, MemberRef[]>();
  for (const m of [...byId.values()].sort(roleCompare)) { const role = m.role || '其他'; groups.set(role, [...(groups.get(role) ?? []), m]); }
  return groups;
}
export const overviewSort = (a: RequirementSummary, b: RequirementSummary) => a.priority.localeCompare(b.priority) || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.title.localeCompare(b.title, 'zh');
export type Scheduled = { plannedStartDate?: string | null; actualStartAt?: string | null; dueDate: string | null };
export const startDate = (i: Scheduled) => i.plannedStartDate || i.actualStartAt?.slice(0, 10) || null;
export const scheduleSort = (a: Scheduled, b: Scheduled) => (startDate(a) ?? '9999').localeCompare(startDate(b) ?? '9999') || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999');
export function taskCoverage(tasks: Scheduled[]) {
  const starts = tasks.map(startDate).filter((v): v is string => !!v).sort();
  const ends = tasks.map(t => t.dueDate).filter((v): v is string => !!v).sort();
  return starts.length && ends.length ? { start: starts[0]!, end: ends[ends.length - 1]! } : null;
}

export type GanttItem = Scheduled & { status: string; createdAt: string; actualDoneAt?: string | null; closedAt?: string | null };
export const calendarDate = (value: string, timezone = 'Asia/Shanghai') => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
export const dayDifference = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
export function ganttInterval(item: GanttItem, today: string, timezone = 'Asia/Shanghai') {
  const closed = ['done', 'cancelled'].includes(item.status);
  const active = !closed && (!!item.actualStartAt || ['in_progress', 'reviewing', 'ready', 'rolling_out', 'to_review'].includes(item.status));
  const scheduled = !!(item.plannedStartDate || item.dueDate || item.actualStartAt);
  if (!active && !closed && !scheduled) return null;
  const start = item.plannedStartDate || (item.actualStartAt && calendarDate(item.actualStartAt, timezone)) || calendarDate(item.createdAt, timezone);
  const finish = closed ? (item.actualDoneAt || item.closedAt) : null;
  const rawEnd = closed ? (finish ? calendarDate(finish, timezone) : start) : active ? (item.dueDate && item.dueDate > today ? item.dueDate : today) : (item.dueDate || start);
  const end = rawEnd < start ? start : rawEnd;
  return { start, end, active, closed, undated: active && !item.dueDate, overdueDays: active && item.dueDate ? Math.max(0, dayDifference(today, item.dueDate)) : 0, elapsedDays: Math.max(1, dayDifference(today, start) + 1) };
}
export const ganttBarWidth = (start: string, end: string, dayWidth: number) => Math.max(24, (dayDifference(end, start) + 1) * dayWidth);
export function ganttCoverage(items: GanttItem[], today: string, timezone = 'Asia/Shanghai') {
  const intervals = items.map(item => ganttInterval(item, today, timezone)).filter((v): v is NonNullable<typeof v> => v !== null);
  if (!intervals.length) return null;
  return { start: intervals.map(i => i.start).sort()[0]!, end: intervals.map(i => i.end).sort().at(-1)! };
}
