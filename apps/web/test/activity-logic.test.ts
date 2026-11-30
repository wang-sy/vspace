import { describe, expect, it } from 'vitest';
import { activityGroup, activityOrder, staleLabel } from '../src/components/activity-logic.ts';
const now = Date.parse('2026-11-30T00:00:00Z');
describe('business activity grouping', () => {
  it('uses exact seven and thirty day boundaries', () => {
    expect(activityGroup('2026-11-23T00:00:01Z', now)).toBe('近 7 天');
    expect(activityGroup('2026-11-23T00:00:00Z', now)).toBe('近 30 天');
    expect(activityGroup('2026-10-31T00:00:00Z', now)).toContain('更早');
    expect(activityGroup(null, now)).toBe('时间待核实');
  });
  it('prioritizes manual follow-up within the same group', () => {
    const rows = [{id:'source', status:'planned', businessActivityAt:'2026-11-29T00:00:00Z'}, {id:'manual', status:'planned', businessActivityAt:'2026-11-28T00:00:00Z', manualActivityAt:'2026-11-28T00:00:00Z'}];
    expect(activityOrder(rows, now).map(x => x.id)).toEqual(['manual', 'source']);
  });
  it('labels old active and review statuses without changing them', () => {
    expect(staleLabel({id:'a',status:'in_progress',businessActivityAt:'2026-09-01T00:00:00Z'}, now)).toBe('当前状态待确认 · 最后有证活动 @2026-09-01');
    expect(staleLabel({id:'a',status:'reviewing',businessActivityAt:'2026-09-01T00:00:00Z'}, now)).toContain('状态待确认');
    expect(staleLabel({id:'a',status:'done',businessActivityAt:'2026-09-01T00:00:00Z'}, now)).toBeNull();
  });
});

it('概览只列近期证据与活跃但缺少近期证据的事项', async () => {
  const { overviewGroups } = await import('../src/components/activity-logic.ts');
  const now = Date.parse('2026-11-30T00:00:00Z');
  const groups = overviewGroups([
    {id:'recent',status:'in_progress',lastEvidencedAt:'2026-11-29T00:00:00Z'},
    {id:'month',status:'planned',lastEvidencedAt:'2026-11-10T00:00:00Z'},
    {id:'active',status:'ready'},
    {id:'old-done',status:'done',lastEvidencedAt:'2026-01-01T00:00:00Z'},
    {id:'old-planned',status:'planned'},
    {id:'recent-done',status:'done',lastEvidencedAt:'2026-11-29T00:00:00Z'},
  ], now);
  expect(groups.recent.map(x=>x.id)).toEqual(['recent']);
  expect(groups.month.map(x=>x.id)).toEqual(['month']);
  expect(groups.stale.map(x=>x.id)).toEqual(['active']);
});
