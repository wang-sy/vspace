import { describe, expect, it } from 'vitest';
import { dayNumber, maxZoomDays, readView, serializeView, timelineTicks, timelineView, viewRange, zoomView } from '../src/pages/gantt-viewport.ts';

const today = '2026-11-30';
const week = readView(null, null, today);

describe('甘特时间视野', () => {
  it('opens the most recent week and retains the month preset and custom shared dates', () => {
    expect(viewRange(week)).toEqual({ start: '2026-11-24', end: today });
    expect(viewRange(readView('30d', null, today)).start).toBe('2026-11-01');
    expect(viewRange(readView('12d', '2027-01-02', today))).toEqual({ start:'2026-12-22', end:'2027-01-02' });
    expect(readView('bogus','2026-02-31',today)).toEqual(week);
  });
  it('pans a week across years without changing zoom', () => {
    const earlier = timelineView(week.start - 365, week.days);
    expect(viewRange(earlier)).toEqual({ start:'2025-11-24', end:'2025-11-30' });
    const forward = timelineView(earlier.start + 730, earlier.days);
    expect(viewRange(forward)).toEqual({ start:'2027-11-24', end:'2027-11-30' });
  });
  it('retains sub-day pans and includes partially visible dates across midnight', () => {
    const start = dayNumber('2026-12-31') + .75;
    const view = timelineView(start, 1);
    expect(view.start).toBe(start);
    expect(viewRange(view)).toEqual({ start: '2026-12-31', end: '2027-01-01' });
    const axis = timelineTicks(view, 600, '2026-12-31');
    expect(axis.labels.map(d => d.day)).toEqual([Math.floor(start), Math.ceil(start)]);
    expect(axis.todayVisible).toBe(true);
    expect(axis.todayIndex).toBe(-.75);
    expect(timelineTicks(view, 600, '2027-01-01').todayIndex).toBe(.25);
    expect(timelineTicks(timelineView(Math.ceil(start), 1), 600, '2026-12-31').todayVisible).toBe(false);
  });
  it('restores smooth scroll positions from links and leaves whole-day links compatible', () => {
    expect(serializeView(week, today)).toEqual({ range: null, end: null, offset: null });
    const view = timelineView(dayNumber('2026-11-17') + .0625, 10);
    const share = serializeView(view, today);
    expect(share).toEqual({ range: '10d', end: '2026-11-26', offset: '0.0625' });
    expect(readView(share.range, share.end, today, share.offset)).toEqual(view);
    // A shared position near today must still point to the same dates tomorrow.
    const partial = timelineView(week.start + .00000001, 7);
    const params = serializeView(partial, today);
    expect(params.offset).toBe('0.00000001');
    expect(readView(params.range, params.end, '2026-12-01', params.offset)).toEqual(partial);
    const beforeMidnight = timelineView(week.start + .999999999, 7);
    expect(serializeView(beforeMidnight, today)).toEqual({ range: null, end: '2026-12-01', offset: null });
    expect(readView(null, null, today, 'Infinity')).toEqual(week);
    expect(readView(null, null, today, '1.5')).toEqual(week);
  });
  it('zooms around the cursor or pinch midpoint, pans during pinch, and clamps valid calendar bounds', () => {
    const v = zoomView(week, 35, .25);
    expect(v.start + v.days * .25).toBe(week.start + week.days * .25);
    expect(zoomView(v, 7, .25)).toEqual(week);
    expect(zoomView(week, 7, .5, 1).start).toBe(week.start - 3.5);
    expect(zoomView(week, 0).days).toBe(1);
    expect(zoomView(week, 100000).days).toBe(maxZoomDays);
    expect(viewRange(timelineView(-1e9, 7)).start).toBe('0001-01-01');
    expect(viewRange(timelineView(1e9, 7)).end).toBe('9999-12-31');
  });
  it('marks today only inside the window and keeps labels sparse when zoomed out', () => {
    expect(timelineTicks(week,400,today).labels).toHaveLength(7);
    expect(timelineTicks(readView('30d',null,today),600,today).labels.map(d => d.text)).toEqual(['11/02','11/09','11/16','11/23','11/30']);
    const before = timelineView(dayNumber('2020-01-01'),1000);
    const axis = timelineTicks(before,450,today);
    expect(axis.todayVisible).toBe(false);
    expect(axis.labels.length).toBeGreaterThan(1);
    expect(axis.labels.length).toBeLessThan(11);
    expect(timelineTicks(timelineView(dayNumber(today),1),200,today).todayVisible).toBe(true);
  });
  it('anchors weekly and monthly ticks to the calendar during a drag', () => {
    const monday = dayNumber('2026-11-02');
    const weekly = timelineTicks(timelineView(monday + .5, 30), 600, today);
    expect(weekly.labels.map(d => d.day)).toEqual([monday, monday + 7, monday + 14, monday + 21, monday + 28]);
    const november = dayNumber('2026-11-01');
    const monthly = timelineTicks(timelineView(november + .25, 180), 800, today);
    expect(monthly.labels.slice(0, 2).map(d => d.day)).toEqual([november, dayNumber('2026-12-01')]);
  });
});
