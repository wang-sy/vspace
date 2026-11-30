import { describe, expect, it } from 'vitest';
import { requirementClosedAt } from '../src/domain/closure.ts';

const d = (n: number) => new Date(`2026-01-0${n}T00:00:00Z`);
const event = (n: number, to: string) => ({ createdAt: d(n), event: JSON.stringify({ kind: 'changed', changes: [{ field: 'status', from: 'planned', to }] }) });

describe('requirementClosedAt', () => {
  const row = { status: 'cancelled', actualDoneAt: null, updatedAt: d(5) };
  it('uses actual completion first, then the latest close event, then updatedAt', () => {
    expect(requirementClosedAt({ ...row, actualDoneAt: d(1) }, [event(3, 'done')])).toEqual(d(1));
    expect(requirementClosedAt(row, [event(2, 'done'), event(4, 'cancelled'), event(3, 'planned')])).toEqual(d(4));
    expect(requirementClosedAt(row, [])).toEqual(d(5));
  });
  it('does not report a close time for an open requirement', () => {
    expect(requirementClosedAt({ ...row, status: 'planned' }, [event(2, 'done')])).toBeNull();
  });
});
