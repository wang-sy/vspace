import { expect, it } from 'vitest';
import { ganttTree, includeTaskParents, recordedTaskSpan, visibleRequirements } from '../src/pages/gantt-fold.ts';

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
  const tree = ganttTree({ requirements:[week,old,undated], tasks }, undefined, range, zone, false);
  expect(tree.children.get('week')!.map(t => t.id)).toEqual(['current','past','unknown','done']);
  expect(tree.tracks.get('recorded')).toEqual({kind:'recorded', ...range});
  expect(tree.tracks.has('unknown')).toBe(false);
  expect(tree.spans.has('recorded')).toBe(false);
  expect(tree.standalone.map(t => t.id)).toEqual(['standalone']);
  const first = visibleRequirements(tree.requirements,tree.recent,new Set(),undefined,3,false);
  expect(first.visible.map(r => r.id)).toEqual(['week']);
  expect(first.remaining).toBe(2);
  expect(visibleRequirements(tree.requirements,tree.recent,new Set(),first.count+3,3,false).visible).toHaveLength(3);
  expect(visibleRequirements(tree.requirements,tree.recent,new Set(['old']),undefined,3,false).visible.map(r => r.id)).toEqual(['week','old']);
  const future = new Map<string,string>();
  const pinned = new Set([week.id,old.id]);
  expect(visibleRequirements(tree.requirements,future,pinned,undefined,3,false).visible.map(r => r.id)).toEqual([week.id,old.id]);
  pinned.delete(week.id);
  expect(visibleRequirements(tree.requirements,future,pinned,undefined,3,false).visible.map(r => r.id)).toEqual([old.id]);
});
it('lets a whole topic reveal requirements even when the viewport has no matching dates', () => {
  const tree=ganttTree({requirements:[old,undated],tasks:[]},undefined,range,zone,false);
  expect(visibleRequirements(tree.requirements,tree.recent,new Set(),undefined,3,false)).toMatchObject({visible:[],remaining:2,count:0});
  expect(visibleRequirements(tree.requirements,tree.recent,new Set(),3,3,false).visible).toHaveLength(2);
});
it('preserves filter matches, parent context, and the full membership of an explicitly opened match', () => {
  const mine=task('matching task',old.id), sibling=task('nonmatching sibling',old.id);
  const a=task('other task',week.id);
  const tree=ganttTree({requirements:[week], tasks:[mine]}, {requirements:[old,week,undated],tasks:[mine,sibling,a]},range,zone,false);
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
