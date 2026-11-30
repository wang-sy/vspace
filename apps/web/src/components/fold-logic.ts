// SCALE.md: most requirements have at most five tasks; Topic lists have 18–75 requirements.
export const FOLD_PAGE = 10;
export const TASK_FOLD_PAGE = 5;
export function visibleCount(total: number, limit: number) {
  const shown = Math.min(total, limit);
  return { shown, remaining: total - shown };
}
