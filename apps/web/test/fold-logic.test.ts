import { describe, expect, it } from 'vitest';
import { FOLD_PAGE, TASK_FOLD_PAGE, visibleCount } from '../src/components/fold-logic.ts';

describe('folding lists', () => {
  it('shows small lists without a remainder', () => expect(visibleCount(4, TASK_FOLD_PAGE)).toEqual({ shown: 4, remaining: 0 }));
  it('shows large lists in batches with the remaining count', () => {
    expect(visibleCount(26, FOLD_PAGE)).toEqual({ shown: 10, remaining: 16 });
    expect(visibleCount(26, FOLD_PAGE * 2)).toEqual({ shown: 20, remaining: 6 });
  });
  it('keeps broad filtered results bounded', () => {
    expect(visibleCount(26, 10)).toEqual({ shown: 10, remaining: 16 });
  });
});
