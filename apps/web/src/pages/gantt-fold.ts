import { calendarDate, ganttInterval, type DateWindow, type GanttItem, type GanttSpan } from './progress-logic.ts';

/** Retain matched requirements and include parents of matching tasks for search context. */
export function includeTaskParents<T extends { id: string }>(matches: T[], parents: T[], taskParentIds: string[], searching: boolean): T[] {
  if (!searching) return matches;
  const ids = new Set(matches.map(item => item.id));
  const needed = new Set(taskParentIds);
  return [...matches, ...parents.filter(parent => needed.has(parent.id) && !ids.has(parent.id))];
}


type TreeItem = GanttItem & { id: string; priority: string };
type TreeTask = TreeItem & {
  requirement: { id: string } | null;
  actualStartAt?: string | null;
  actualDoneAt?: string | null;
};
export type TaskTrack = GanttSpan | (DateWindow & { kind: 'recorded' });

/** These dates document a task's recorded execution, independently of verified activity. */
export function recordedTaskSpan(task: TreeTask, timezone: string): TaskTrack | null {
  const day = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? calendarDate(value, timezone) : null;
  const start = day(task.actualStartAt), end = day(task.actualDoneAt);
  if (start && end && end < start) return null;
  if (!start && !end) return null;
  return { kind: 'recorded', start: start ?? end!, end: end ?? start! };
}

const isClosed = (item: TreeItem) => item.status === 'done' || item.status === 'cancelled';

export function ganttTree<R extends TreeItem, T extends TreeTask>(
  matches: { requirements: R[]; tasks: T[] },
  context: { requirements: R[]; tasks: T[] } | undefined,
  timezone: string,
  showDone: boolean,
) {
  const filtered = !!context;
  const matchedRequirements = new Set(matches.requirements.map(r => r.id));
  const matchedTasks = new Set(matches.tasks.map(t => t.id));
  const childMatches = new Set(matches.tasks.filter(t => showDone || !isClosed(t)).flatMap(t => t.requirement ? [t.requirement.id] : []));
  const candidates = includeTaskParents(matches.requirements, context?.requirements ?? [], [...childMatches], filtered);
  const children = new Map<string, T[]>();
  const standalone: T[] = [];
  const tracks = new Map<string, TaskTrack>();
  const latestDates = new Map<string, string>();

  function rememberLatest(id: string, date: string) {
    if (date > (latestDates.get(id) ?? '')) latestDates.set(id, date);
  }

  function measure(item: R | T) {
    const track = ganttInterval(item, timezone) ?? ('requirement' in item ? recordedTaskSpan(item, timezone) : null);
    if (!track) return '';
    tracks.set(item.id, track);
    // A complete plan takes precedence when drawing, but later activity still counts for sorting.
    const activity = track.kind === 'planned'
      ? ganttInterval({ ...item, plannedStartDate: null, dueDate: null }, timezone)
      : null;
    return activity && activity.end > track.end ? activity.end : track.end;
  }

  for (const t of context?.tasks ?? matches.tasks) {
    const inResults = matchedTasks.has(t.id);
    const date = measure(t);
    rememberLatest(t.id, date);
    const included = inResults && (showDone || !isClosed(t));
    if (t.requirement) {
      const id = t.requirement.id;
      if (included) rememberLatest(id, date);
      const list = children.get(id) ?? [];
      list.push(t);
      children.set(id, list);
    } else if (included) standalone.push(t);
  }
  const requirements = candidates.filter(r => (matchedRequirements.has(r.id) && (showDone || !isClosed(r))) || childMatches.has(r.id));
  for (const r of requirements) {
    const date = measure(r);
    if (matchedRequirements.has(r.id) && (showDone || !isClosed(r))) rememberLatest(r.id, date);
  }

  const newestFirst = (a: TreeItem, b: TreeItem) => (latestDates.get(b.id) ?? '').localeCompare(latestDates.get(a.id) ?? '');
  const breakTie = (a: TreeItem, b: TreeItem) => a.priority.localeCompare(b.priority) || a.id.localeCompare(b.id);
  const taskOrder = (a: T, b: T) => newestFirst(a, b) || breakTie(a, b);
  for (const list of children.values()) list.sort(taskOrder);
  standalone.sort(taskOrder);
  requirements.sort((a, b) => newestFirst(a, b) ||
    Number(matchedRequirements.has(b.id)) - Number(matchedRequirements.has(a.id)) || breakTie(a, b));
  return { requirements, children, standalone, tracks, matchedTasks, childMatches };
}
