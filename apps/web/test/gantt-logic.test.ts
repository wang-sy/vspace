import { describe, expect, it } from 'vitest';
import { calendarDate, clipDates, ganttInterval, ganttNameWidth, ganttRange } from '../src/pages/progress-logic.ts';

const base = { status: 'in_progress', plannedStartDate: null, dueDate: null };
const timezone = 'Asia/Shanghai';
const week = ganttRange('2026-11-30', 7);
const month = ganttRange('2026-11-30', 30);

describe('近期甘特窗口', () => {
  it('含今天，按自然日跨月、跨年和闰日计算', () => {
    expect(week).toEqual({ start: '2026-11-24', end: '2026-11-30' });
    expect(month).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(ganttRange('2027-01-02', 7).start).toBe('2026-12-27');
    expect(ganttRange('2024-03-01', 30).start).toBe('2024-02-01');
  });
  it('远期计划、旧的单边计划和已结束的历史活动均不占行', () => {
    expect(ganttInterval({ ...base, plannedStartDate: '2026-10-01' }, timezone, week)).toBeNull();
    expect(ganttInterval({ ...base, dueDate: '2026-12-01' }, timezone, week)).toBeNull();
    expect(ganttInterval({ ...base, status: 'done', firstEvidencedAt: '2025-09-01', lastEvidencedAt: '2025-10-01' }, timezone, month)).toBeNull();
  });
  it('确定起止且覆盖窗口的计划显示，跨界条裁到首末可见日', () => {
    const all = ganttInterval({ ...base, plannedStartDate: '2026-10-01', dueDate: '2026-12-02' }, timezone, week);
    expect(all).toEqual({ kind: 'planned', start: '2026-10-01', end: '2026-12-02' });
    expect(clipDates(all!, week)).toEqual(week);
    expect(clipDates({ start: '2026-10-01', end: '2026-11-24' }, week)).toEqual({ start: week.start, end: week.start });
    expect(clipDates({ start: '2026-11-30', end: '2026-12-10' }, week)).toEqual({ start: week.end, end: week.end });
  });
  it('旧计划本周有实际进展，只画有记录的日子', () => {
    const item = { ...base, plannedStartDate: '2026-10-01', lastEvidencedAt: '2026-11-25' };
    expect(ganttInterval(item, timezone, week)).toEqual({ kind: 'actual', start: '2026-11-25', end: '2026-11-25' });
    expect(ganttInterval({ ...item, dueDate: '2026-10-08' }, timezone, week)?.kind).toBe('actual');
  });
  it('单个计划日期作为该日标记，无进展不会跨日延伸', () => {
    const item = { ...base, dueDate: '2026-11-15' };
    expect(ganttInterval(item, timezone, week)).toBeNull();
    expect(ganttInterval(item, timezone, month)).toEqual({ kind: 'open', start: item.dueDate, end: item.dueDate });
  });
  it('按成员时区匹配活动，导入创建时间不能充当进展', () => {
    const item = { ...base, createdAt:'2026-11-30T00:00:00Z', description:'2026-11-30' };
    expect(ganttInterval(item, timezone)).toBeNull();
    expect(ganttInterval({ ...item, manualActivityAt: '2026-11-23T16:30:00Z' }, timezone, week)?.start).toBe(week.start);
    expect(ganttInterval({ ...item, businessActivityAt: '2026-11-23T16:30:00Z' }, 'America/New_York', week)).toBeNull();
    expect(calendarDate('2026-11-30', 'America/New_York')).toBe('2026-11-30');
    expect(ganttNameWidth(390,360)).toBe(132);
  });
});

it('过去的七天窗口能命中首末记录之间的真实事件', () => {
  const item = { ...base, firstEvidencedAt: '2025-01-03', lastEvidencedAt: '2026-01-05', activityDates: ['2025-06-03'] };
  expect(ganttInterval(item, timezone, ganttRange('2025-06-05', 7))).toEqual({
    kind: 'actual', start: '2025-06-03', end: '2025-06-03',
  });
  expect(ganttInterval(item, timezone, ganttRange('2025-06-15', 7))).toBeNull();
});
