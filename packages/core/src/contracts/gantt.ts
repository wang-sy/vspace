export type GanttItem = {
  actualStartAt?: string | null;
  plannedStartDate?: string | null;
  dueDate: string | null;
  status: string;
  activityDates?: string[];
  firstEvidencedAt?: string | null;
  lastEvidencedAt?: string | null;
  manualActivityAt?: string | null;
  businessActivityAt?: string | null;
};
export type DateWindow = { start: string; end: string };
export type GanttSpan = DateWindow & { kind: 'planned' | 'open' | 'actual' };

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
