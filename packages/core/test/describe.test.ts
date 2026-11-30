import { describe, expect, it } from 'vitest';
import { describeChange, describeEvent } from '../src/contracts/describe.ts';

describe('系统事件展示', () => {
  it('将任务结束事件和未知字段转换为面向用户的文案', () => {
    expect(describeEvent({ kind: 'changed', changes: [{ field: 'allTasksClosed', from: false, to: true }] }, 'requirement')).toBe('任务已全部结束，可确认是否完成需求');
    expect(describeChange({ field: 'internalField', from: null, to: 'value' }, 'task')).not.toContain('internalField');
    expect(describeChange({ field: 'status', from: 'in_progress', to: 'unknown_enum' }, 'task')).not.toContain('unknown_enum');
  });
});
