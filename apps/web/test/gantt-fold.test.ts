import { expect, it } from 'vitest';
import { ganttTree, includeTaskParents, recordedTaskSpan } from '../src/pages/gantt-fold.ts';

it('reveals the parent for a task-only search and does not duplicate a matching parent', () => {
  const parents = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  expect(includeTaskParents([parents[0]!], parents, ['a', 'b'], true).map(p => p.id)).toEqual(['a', 'b']);
  expect(includeTaskParents([parents[0]!], parents, ['b'], false).map(p => p.id)).toEqual(['a']);
});

const range = { start: '2026-11-24', end: '2026-11-30' };
const zone = 'Asia/Shanghai';
const requirement = (id: string, dueDate: string | null = null) => ({ id, dueDate, status: 'in_progress', priority: 'P1' });
const task = (id: string, parent: string | null, dueDate: string | null = null) => ({
  ...requirement(id, dueDate), requirement: parent ? { id: parent } : null,
  actualStartAt: null as string | null, actualDoneAt: null as string | null,
});
const week = requirement('week', range.start);
const old = requirement('old', '2026-10-10');
const undated = requirement('no-date');

it('keeps all owned tasks in the tree, independently of dates and the finished-item switch', () => {
  const tasks = [
    task('current', week.id, range.end), task('past', week.id, '2026-10-09'), task('unknown', week.id),
    { ...task('done', week.id), status:'done' },
    { ...task('recorded', old.id), actualStartAt: range.start, actualDoneAt: range.end },
    task('standalone', null),
  ];
  const tree = ganttTree({ requirements:[week,old,undated], tasks }, undefined, zone, false);
  expect(tree.children.get('week')!.map(t => t.id)).toEqual(['current','past','done','unknown']);
  expect(tree.tracks.get('recorded')).toEqual({kind:'recorded', ...range});
  expect(tree.tracks.has('unknown')).toBe(false);
  expect(tree.standalone.map(t => t.id)).toEqual(['standalone']);
});
it('sorts by the latest known dates across the full data set, with undated rows last', () => {
  const withActivity = { ...requirement('activity', '2026-11-01'), plannedStartDate: '2026-10-01', lastEvidencedAt: '2026-11-30T17:00:00Z' };
  const future = requirement('future', '2026-12-04');
  const tasks = [
    task('child', old.id, '2026-11-29'),
    task('standalone-old', null, '2026-10-10'),
    task('standalone-new', null, '2026-12-01'),
    { ...task('child-closed', week.id, '2026-12-05'), status: 'done' },
  ];
  const requirements = [undated, week, future, old, withActivity];
  const tree = ganttTree({ requirements, tasks }, undefined, zone, false);
  expect(tree.requirements.map(r => r.id)).toEqual(['future', 'activity', 'old', 'week', 'no-date']);
  expect(tree.standalone.map(t => t.id)).toEqual(['standalone-new', 'standalone-old']);
  expect(ganttTree({ requirements, tasks }, undefined, zone, true).requirements[0]?.id).toBe(week.id);
});
it('preserves filter matches, parent context, and the full membership of an explicitly opened match', () => {
  const mine=task('matching task',old.id), sibling=task('nonmatching sibling',old.id);
  const a=task('other task',week.id);
  const tree=ganttTree({requirements:[week], tasks:[mine]}, {requirements:[old,week,undated],tasks:[mine,sibling,a]},zone,false);
  expect(new Set(tree.requirements.map(r=>r.id))).toEqual(new Set([old.id,week.id]));
  expect(tree.children.get(old.id)).toHaveLength(2);
  expect(tree.children.get(week.id)).toHaveLength(1);
  expect(tree.matchedTasks).toEqual(new Set([mine.id]));
});
it('uses one recorded date as a single day and never substitutes import time, a parent date or today', () => {
  expect(recordedTaskSpan(task('x','p'),zone)).toBeNull();
  expect(recordedTaskSpan({ ...task('x','p'), actualStartAt:'2026-11-23T17:00:00Z' },zone)).toEqual({
    kind:'recorded',start:'2026-11-24',end:'2026-11-24',
  });
  expect(recordedTaskSpan({ ...task('x','p'), actualStartAt:'2026-11-25',actualDoneAt:'2026-11-01' },zone)).toBeNull();
});
