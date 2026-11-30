import { describe, expect, it } from 'vitest';
import { calendarDate, ganttBarWidth, ganttCoverage, ganttInterval } from '../src/pages/progress-logic.ts';
const base = { status: 'in_progress', plannedStartDate: null, actualStartAt: '2026-11-28T16:30:00Z', createdAt: '2026-11-25T00:00:00Z', dueDate: null };
describe('甘特日期', () => {
  it('按上海日历日和起点优先级计算', () => { expect(calendarDate(base.actualStartAt)).toBe('2026-11-29'); expect(ganttInterval(base, '2026-11-30')?.start).toBe('2026-11-29'); expect(ganttInterval({ ...base, plannedStartDate: '2026-11-27' }, '2026-11-30')?.start).toBe('2026-11-27'); expect(ganttInterval({ ...base, actualStartAt: null }, '2026-11-30')?.start).toBe('2026-11-25'); });
  it('未定结束覆盖今天，到期当天不逾期，次日起计算', () => { expect(ganttInterval(base, '2026-11-30')).toMatchObject({ end: '2026-11-30', elapsedDays: 2, undated: true }); expect(ganttInterval({ ...base, dueDate: '2026-11-30' }, '2026-11-30')?.overdueDays).toBe(0); expect(ganttInterval({ ...base, dueDate: '2026-11-29' }, '2026-11-30')).toMatchObject({ end: '2026-11-30', overdueDays: 1 }); });
  it('待排期、计划及关闭时间', () => { expect(ganttInterval({ ...base, status: 'todo', actualStartAt: null }, '2026-11-30')).toBeNull(); expect(ganttInterval({ ...base, status: 'todo', actualStartAt: null, plannedStartDate: '2026-11-20', dueDate: '2026-12-01' }, '2026-11-30')?.end).toBe('2026-12-01'); expect(ganttInterval({ ...base, status: 'done', dueDate: '2026-11-29', closedAt: '2026-12-02T00:00:00Z' }, '2026-11-30')?.end).toBe('2026-12-02'); });
  it('包含首尾日期，短条至少 24 像素，任务覆盖到今天', () => { expect(ganttBarWidth('2026-11-30', '2026-11-30', 36)).toBe(36); expect(ganttBarWidth('2026-11-30', '2026-11-30', 5)).toBe(24); expect(ganttCoverage([base], '2026-11-30')).toEqual({ start: '2026-11-29', end: '2026-11-30' }); });
});
