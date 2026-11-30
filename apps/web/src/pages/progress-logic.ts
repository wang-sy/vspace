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


export type GanttItem = Scheduled & {
  status: string;
  activityDates?: string[];
  firstEvidencedAt?: string | null;
  lastEvidencedAt?: string | null;
  manualActivityAt?: string | null;
  businessActivityAt?: string | null;
};
export type DateWindow = { start: string; end: string };
export type GanttSpan = DateWindow & { kind: 'planned' | 'open' | 'actual' };
export type GanttDays = 7 | 30;

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
export function calendarDate(value: string, timezone = 'Asia/Shanghai') {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  let formatter = dateFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateFormatters.set(timezone, formatter);
  }
  return formatter.format(new Date(value));
}
export const dayDifference = (a: string, b: string) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
export function shiftDay(day: string, delta: number) {
  const value = new Date(day + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + delta);
  return value.toISOString().slice(0, 10);
}
export function ganttRange(today: string, days: GanttDays): DateWindow {
  return { start: shiftDay(today, 1 - days), end: today };
}
export function clipDates(span: DateWindow, range: DateWindow): DateWindow | null {
  const start = span.start < range.start ? range.start : span.start;
  const end = span.end > range.end ? range.end : span.end;
  return start <= end ? { start, end } : null;
}

// An open-ended plan supplies one known day. Only a dated activity can bring an
// older one back into the window. Imported creation timestamps are never used.
export function ganttInterval(item: GanttItem, timezone: string, range?: DateWindow): GanttSpan | null {
  const { plannedStartDate: start, dueDate: end } = item;
  if (start && end && start <= end && (!range || clipDates({ start, end }, range))) {
    return { kind: 'planned', start, end };
  }
  const within = (day: string) => !range || (day >= range.start && day <= range.end);
  const plannedDay = start || end;
  const events = [...(item.activityDates ?? []), item.firstEvidencedAt, item.lastEvidencedAt, item.manualActivityAt, item.businessActivityAt]
    .filter((date): date is string => !!date && Number.isFinite(Date.parse(date)))
    .map(date => calendarDate(date, timezone))
    .filter(within);
  if (plannedDay && (!start || !end) && within(plannedDay)) {
    const dates = [plannedDay, ...events].sort();
    return { kind: 'open', start: dates[0]!, end: dates.at(-1)! };
  }
  if (!events.length) return null;
  events.sort();
  return { kind: 'actual', start: events[0]!, end: events.at(-1)! };
}

export const ganttNameWidth = (viewportWidth: number, desktopWidth: number) => viewportWidth < 640 ? 132 : Math.min(desktopWidth, Math.floor(viewportWidth * 0.5));
