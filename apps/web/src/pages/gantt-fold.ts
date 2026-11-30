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
  range: DateWindow,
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
  const spans = new Map<string, GanttSpan>(); // dated activity / plans visible in the viewport
  const tracks = new Map<string, TaskTrack>(); // known dates for all accessible rows
  const recent = new Map<string, string>();
  const currentTasks = new Set<string>();

  function measure(item: R | T) {
    const visible = ganttInterval(item, timezone, range);
    if (visible) spans.set(item.id, visible);
    const known = visible ?? ganttInterval(item, timezone) ?? ('requirement' in item ? recordedTaskSpan(item, timezone) : null);
    if (known) tracks.set(item.id, known);
    return visible ? (visible.end < range.end ? visible.end : range.end) : '';
  }

  for (const t of context?.tasks ?? matches.tasks) {
    const inResults = matchedTasks.has(t.id);
    const inRange = measure(t);
    if (inRange && inResults && (showDone || !isClosed(t))) {
      currentTasks.add(t.id);
      if (t.requirement) {
        const id = t.requirement.id;
        if ((recent.get(id) ?? '') < inRange) recent.set(id, inRange);
      }
    }
    if (t.requirement) {
      const id = t.requirement.id;
      const list = children.get(id) ?? [];
      list.push(t);
      children.set(id, list);
    } else if (inResults && (showDone || !isClosed(t))) standalone.push(t);
  }
  const requirements = candidates.filter(r => (matchedRequirements.has(r.id) && (showDone || !isClosed(r))) || childMatches.has(r.id));
  for (const r of requirements) {
    const inRange = measure(r);
    if (matchedRequirements.has(r.id) && (showDone || !isClosed(r)) && inRange > (recent.get(r.id) ?? '')) recent.set(r.id, inRange);
  }

  const trackOrder = (a: T, b: T) => Number(currentTasks.has(b.id)) - Number(currentTasks.has(a.id)) ||
    Number(matchedTasks.has(b.id)) - Number(matchedTasks.has(a.id)) ||
    (tracks.get(b.id)?.end ?? '').localeCompare(tracks.get(a.id)?.end ?? '') || a.priority.localeCompare(b.priority);
  for (const list of children.values()) list.sort(trackOrder);
  standalone.sort(trackOrder);
  requirements.sort((a,b) => (recent.get(b.id) ?? '').localeCompare(recent.get(a.id) ?? '') ||
    Number(matchedRequirements.has(b.id)) - Number(matchedRequirements.has(a.id)) || a.priority.localeCompare(b.priority));
  return { requirements, children, standalone, tracks, spans, recent, currentTasks, matchedTasks, childMatches };
}

/** Keep manually opened parents visible when jumping to a child's date or panning away. */
export function visibleRequirements<T extends { id: string }>(
  items: T[], recent: ReadonlyMap<string,string>, activeParents: ReadonlySet<string>, limit: number | undefined, step: number, filtered: boolean,
) {
  const firstPage = filtered ? step : Math.min(step, items.filter(r => recent.has(r.id)).length);
  const count = limit ?? firstPage;
  const visible = items.filter((r,index) => index < count || activeParents.has(r.id));
  return { visible, remaining: items.length - visible.length, count };
}
