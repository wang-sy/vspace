import { parseEvent } from './journal.ts';

/** Effective close time for a currently closed requirement. Events may be in any order. */
export function requirementClosedAt(row: { status: string; actualDoneAt: Date | null; updatedAt: Date }, events: { event: string | null; createdAt: Date }[]): Date | null {
  if (!['done', 'cancelled'].includes(row.status)) return null;
  if (row.actualDoneAt) return row.actualDoneAt;
  let latest: Date | null = null;
  for (const entry of events) {
    const event = parseEvent(entry.event);
    if (event?.kind === 'changed' && event.changes.some(c => c.field === 'status' && (c.to === 'done' || c.to === 'cancelled')) && (!latest || entry.createdAt > latest)) latest = entry.createdAt;
  }
  return latest ?? row.updatedAt;
}
