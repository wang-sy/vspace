import { describe, expect, it } from 'vitest';
import { listFilterValues, setListFilter } from '../src/pages/list-filters.ts';

describe('列表筛选地址', () => {
  it('组合筛选可从地址恢复，清除时保留其他参数和标签页', () => {
    let params = new URLSearchParams('tab=requirements&board=keep');
    params = setListFilter(params, 'req', 'status', 'in_progress,reviewing');
    params = setListFilter(params, 'req', 'type', 'bug');
    params = setListFilter(params, 'req', 'blocked', '1');
    const restored = new URLSearchParams(params.toString());
    expect(listFilterValues(restored, 'req', 'status')).toEqual(['in_progress', 'reviewing']);
    expect(listFilterValues(restored, 'req', 'type')).toEqual(['bug']);
    expect(restored.get('req.blocked')).toBe('1');
    const cleared = setListFilter(restored, 'req', 'status', '');
    expect(listFilterValues(cleared, 'req', 'status')).toEqual([]);
    expect(cleared.get('tab')).toBe('requirements');
    expect(cleared.get('req.type')).toBe('bug');
  });
});
