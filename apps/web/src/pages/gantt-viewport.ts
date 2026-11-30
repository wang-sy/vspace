import type { DateWindow } from './progress-logic.ts';

const DAY = 86_400_000;
export const dayNumber = (date: string) => Math.floor(Date.parse(date + 'T00:00:00Z') / DAY);
const isoDay = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const firstDay = dayNumber('0001-01-01');
const lastDay = dayNumber('9999-12-31');
export const maxZoomDays = 36_525;
export type TimelineView = { start: number; days: number };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function timelineView(start: number, days: number): TimelineView {
  days = clamp(Math.round(days), 1, maxZoomDays);
  return { start: clamp(start, firstDay, lastDay - days + 1), days };
}

export function viewRange(view: TimelineView): DateWindow {
  return { start: isoDay(Math.floor(view.start)), end: isoDay(Math.ceil(view.start) + view.days - 1) };
}

export function readView(range: string | null, end: string | null, today: string, offset?: string | null) {
  const days = /^\d{1,5}d$/.test(range ?? '') ? Number(range!.slice(0, -1)) : 7;
  const validEnd = end && /^\d{4}-\d\d-\d\d$/.test(end) && Number.isFinite(dayNumber(end)) && isoDay(dayNumber(end)) === end;
  const length = clamp(days || 7, 1, maxZoomDays);
  const fraction = offset && /^0\.\d{1,8}$/.test(offset) ? Number(offset) : 0;
  return timelineView(dayNumber(validEnd ? end : today) - length + 1 + fraction, length);
}

export function serializeView(view: TimelineView, today: string) {
  const first = Math.floor(view.start);
  const fraction = Number((view.start - first).toFixed(8));
  // A fraction rounded to 1 belongs to the following calendar day.
  const end = isoDay(first + Math.floor(fraction) + view.days - 1);
  const offset = fraction > 0 && fraction < 1 ? fraction.toFixed(8).replace(/0+$/, '') : null;
  return {
    range: view.days === 7 ? null : view.days + 'd',
    end: end === today && !offset ? null : end,
    offset,
  };
}

// Keep the chosen date under the cursor, including when two fingers move while pinching.
export function zoomView(view: TimelineView, days: number, anchor = .5, destination = anchor) {
  const length = clamp(Math.round(days), 1, maxZoomDays);
  return timelineView(view.start + anchor * view.days - destination * length, length);
}

export function timelineTicks(view: TimelineView, width: number, today: string) {
  const unit = width / view.days;
  const first = Math.floor(view.start);
  const end = view.start + view.days;
  const labels: { day: number; text: string; weekday?: string }[] = [];
  const daily = view.days <= 14 && unit >= 19;
  if (daily || (view.days <= 160 && unit * 7 >= 43)) {
    const step = daily ? 1 : 7;
    const weekday = new Date(first * DAY).getUTCDay();
    for (let day = first + (daily ? 0 : (8 - weekday) % 7); day < end; day += step) {
      const date = new Date(day * DAY);
      labels.push({ day, text: daily ? String(date.getUTCDate()) : isoDay(day).slice(5).replace('-', '/'),
        weekday: daily ? ['日','一','二','三','四','五','六'][date.getUTCDay()] : undefined });
    }
  } else {
    const monthPixels = 30.44 * unit;
    const step = [1, 3, 6, 12, 24, 60, 120, 240, 600].find(months => months * monthPixels >= 52) ?? 1200;
    const firstDate = new Date(first * DAY);
    const month = firstDate.getUTCFullYear() * 12 + firstDate.getUTCMonth();
    for (let tick = Math.ceil(month / step) * step; ; tick += step) {
      const d = new Date(0);
      d.setUTCFullYear(Math.floor(tick / 12), tick % 12, 1);
      const day = d.getTime() / DAY;
      if (day >= end) break;
      if (day >= first) labels.push({ day, text: step >= 12 ? String(d.getUTCFullYear()) : d.getUTCMonth() === 0 ? d.getUTCFullYear() + '年' : (d.getUTCMonth() + 1) + '月' });
    }
  }
  const now = dayNumber(today);
  const todayVisible = now >= first && now < end;
  return { daily, labels, todayVisible, todayIndex: now - view.start };
}
