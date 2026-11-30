import { useEffect, useMemo, useState, type PointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { REQUIREMENT_STATUSES, REQUIREMENT_STATUS_LABELS, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import type { RequirementDetail, RequirementSummary, TaskSummary } from '@vspace/core/contracts';
import { cardTasks, clipDates, dayDifference, ganttNameWidth, shiftDay, type DateWindow } from './progress-logic.ts';
import { api, errorMessage } from '../lib/api.ts';
import { useAction, useMe, useTopics, useUsers } from '../lib/hooks.ts';
import { Avatar, Checkbox, EmptyState, ErrorState, Loading, PriorityMark, StatusDot } from '../components/ui.tsx';
import { Icon } from '../components/Icon.tsx';
import { Picker, Popover, SelectControl, filterButton } from '../components/Picker.tsx';
import { useFinishRequirements } from '../components/FinishRequirement.tsx';
import { FoldList, useFoldState } from '../components/FoldList.tsx';
import { FOLD_PAGE, TASK_FOLD_PAGE } from '../components/fold-logic.ts';
import { ganttTree, visibleRequirements } from './gantt-fold.ts';

import { maxZoomDays, timelineTicks, viewRange } from './gantt-viewport.ts';
import { useGanttViewport, useTimelineGestures } from './useGanttViewport.ts';

type Dates = { actualStartAt: string | null; actualDoneAt: string | null };
type Req = RequirementSummary & Dates;
type Task = TaskSummary & Dates;
type Item = Req | Task;
type Data = { requirements: Req[]; tasks: Task[] };
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const localDate = (value: string | Date, timezone = 'Asia/Shanghai') => {
  let formatter = dateFormatters.get(timezone);
  if (!formatter) { formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }); dateFormatters.set(timezone, formatter); }
  return formatter.format(new Date(value));
};
const closed = (i: Item) => ['done', 'cancelled'].includes(i.status);
const isReq = (i: Item): i is Req => 'taskCounts' in i;
const link = (i: Item) => `/${isReq(i) ? 'requirements' : 'tasks'}/${i.id}`;
const label = (i: Item) => isReq(i) ? REQUIREMENT_STATUS_LABELS[i.status] : TASK_STATUS_LABELS[i.status];
const inputClass = 'h-8 rounded-md border border-line bg-white px-2 text-[13px] text-ink-2';

function useAggregate(topicId?: string, includeActivityDates = false) {
  const [params, setParams] = useSearchParams();
  const set = (key: string, value: string) => { const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); setParams(next, { replace: true }); };
  const filter = { topicIds: topicId ? [topicId] : params.get('topics')?.split(',').filter(Boolean), memberId: params.get('person'), role: params.get('role'), status: params.get('status')?.split(','), priority: params.get('priority')?.split(','), type: params.get('type')?.split(','), mine: params.get('mine') === '1', overdue: params.get('overdue') === '1', blocked: params.get('blocked') === '1', unfinished: params.get('unfinished') === '1', query: params.get('q'), includeTasks: true, includeActivityDates };
  const query = useQuery({ queryKey: ['aggregate', filter], queryFn: () => api.get<Data>('/api/aggregate', filter) });
  return { params, set, query };
}

function FilterSelect({ label, value, options, onChange, multiple = false }: { label: string; value: string[]; options: { value: string; label: string }[]; onChange: (value: string[]) => void; multiple?: boolean }) {
  const text = value.length === 1 ? options.find(o => o.value === value[0])?.label ?? label : value.length > 1 ? `${label} · ${value.length}` : label;
  return <Picker button={<>{text}<span aria-hidden="true">⌄</span></>} buttonClassName={filterButton} options={options} selected={value} multiple={multiple} onPick={v => onChange(multiple ? value.includes(v) ? value.filter(x => x !== v) : [...value, v] : [v])} clearLabel={value.length ? '清除筛选' : undefined} onClear={() => onChange([])} />;
}
function Filters({ params, set, topicId, gantt = false }: { params: URLSearchParams; set: (k: string, v: string) => void; topicId?: string; gantt?: boolean }) {
  const topics = useTopics(); const users = useUsers();
  const roles = useQuery({ queryKey: ['member-roles'], queryFn: () => api.get<string[]>('/api/member-roles') });
  const select = (key: string, label: string, options: { value: string; label: string }[], multiple = false) => <FilterSelect label={label} value={(params.get(key) ?? '').split(',').filter(Boolean)} options={options} multiple={multiple} onChange={v => set(key, v.join(','))}/>;
  return <div className="my-4 flex flex-wrap items-center gap-2">
    <input className={inputClass} placeholder="搜索标题" value={params.get('q') ?? ''} onChange={e => set('q', e.target.value)} />
    {!topicId && select('topics', '所有 Topic', (topics.data ?? []).map(t => ({ value: t.id, label: t.name })), true)}
    {select('person', '所有成员', (users.data ?? []).map(u => ({ value: u.id, label: u.name })))}
    {select('priority', '所有优先级', ['P0','P1','P2','P3'].map(v => ({ value: v, label: v })))}
    {select('role', '所有角色', (roles.data ?? []).map(v => ({ value: v, label: v })))}
    {select('type', '所有类型', [{value:'product',label:'产品需求'},{value:'tech',label:'技术需求'},{value:'task',label:'任务'},{value:'bug',label:'Bug'}])}
    {gantt && select('status', '所有状态', REQUIREMENT_STATUSES.map(v => ({ value:v, label: REQUIREMENT_STATUS_LABELS[v] })))}
    {([['mine','与我相关'], ['overdue','已逾期'], ['blocked','阻塞中'], ...(gantt ? [['unfinished','未完成']] : [])] as [string, string][]).map(([key, text]) => <Checkbox key={key} checked={params.get(key) === '1'} onChange={v => set(key, v ? '1' : '')} label={text}/>)}
  </div>;
}
function FinishMenu({ onFinish }: { onFinish: () => void }) {
  return <Popover button="⋯" buttonTitle="更多操作" buttonClassName="flex h-7 w-7 items-center justify-center rounded-lg text-ink-3 hover:bg-line-2 focus:opacity-100" width={120}>{close => <button type="button" className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-canvas" onClick={() => { close(); onFinish(); }}>完成</button>}</Popover>;
}

function People({ item, ownersOnly = false }: { item: Pick<Item, 'members'>; ownersOnly?: boolean }) { return <span className="flex -space-x-1">{[...item.members].sort((a, b) => Number(b.duty === 'owner') - Number(a.duty === 'owner')).filter((m, i, all) => (!ownersOnly || m.duty === 'owner') && all.findIndex(x => x.user.id === m.user.id) === i).slice(0, ownersOnly ? 2 : 5).map(m => <span key={`${m.user.id}-${m.duty}`} title={`${m.user.name} · ${m.role || (m.duty === 'owner' ? '负责人' : '参与人')}`}><Avatar user={m.user} size={22} /></span>)}</span>; }
function Card({ item, timezone, finish }: { item: Item; timezone: string; finish: (ids: string[], open: number) => void }) {
  const [expanded, setExpanded] = useFoldState('card', false);
  const [showClosed, setShowClosed] = useFoldState('card-closed', false);
  const details = useQuery({ queryKey: ['requirement', item.id], queryFn: () => api.get<RequirementDetail>(`/api/requirements/${item.id}`), enabled: expanded });
  const update = useAction(({ id, status }: { id: string; status: string }) => api.patch(`/api/tasks/${id}`, { status }));
  const tasks = details.data?.tasks ?? [];
  const { open, finished } = cardTasks(tasks, closed(item));
  return <div draggable onDragStart={e => { e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, kind: 'requirements' })); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('opacity-50'); }} onDragEnd={e => e.currentTarget.classList.remove('opacity-50')} className="group rounded-control border border-line bg-white p-4 shadow-card transition-colors hover:border-primary-200">
    <div className="flex items-start gap-1"><Link to={link(item)} className="line-clamp-2 min-w-0 flex-1 text-sm font-medium text-ink">{item.title}</Link>{isReq(item) && !closed(item) && <span className="opacity-0 group-hover:opacity-100 focus-within:opacity-100"><FinishMenu onFinish={() => finish([item.id], item.taskCounts.open)}/></span>}</div>
    <div className="mt-2 text-xs text-ink-3">{item.topic?.name ?? '未归类'} · <PriorityMark priority={item.priority} showLow /> {item.blocked && <span className="text-red-600">· 阻塞</span>}</div>
    <div className="mt-3 flex items-center gap-2"><People item={item} /><span className="ml-auto"/><span className={`text-xs ${item.dueDate && item.dueDate < localDate(new Date(), timezone) && !closed(item) ? 'text-red-600' : 'text-ink-3'}`}>{item.dueDate}</span>{isReq(item) && <button type="button" aria-expanded={expanded} className="shrink-0 text-xs text-ink-3" onClick={() => setExpanded(!expanded)}>{expanded ? '▾' : '▸'} 任务</button>}</div>
    {isReq(item) && <div onDragStart={e => e.stopPropagation()}>
      {expanded && <div className="mt-2 space-y-2">{details.isLoading && <span className="text-xs text-ink-3">加载中</span>}{details.isError && <button type="button" onClick={() => void details.refetch()}>加载失败，重试</button>}<FoldList items={open} pageSize={TASK_FOLD_PAGE} render={t => <div key={t.id} className="flex items-center gap-1 text-xs"><Link className="min-w-0 flex-1 truncate" to={`/tasks/${t.id}`}>{t.title}</Link><People item={t} /><SelectControl label={`修改任务 ${t.title} 状态`} value={t.status} onChange={status => update.mutate({ id: t.id, status })} options={Object.entries(TASK_STATUS_LABELS).map(([value, label]) => ({ value, label }))} /></div>} />{finished.length > 0 && <><button type="button" className="text-xs text-ink-3" onClick={() => setShowClosed(!showClosed)}>{showClosed ? '▾' : '▸'} 已结束任务</button>{showClosed && <FoldList items={finished} pageSize={TASK_FOLD_PAGE} render={t => <Link key={t.id} className="block text-xs text-ink-3" to={`/tasks/${t.id}`}>{t.title}</Link>}/>}</>}</div>}
    </div>}
  </div>;
}

export function Board({ topicId }: { topicId?: string }) {
  const { params, set, query } = useAggregate(topicId); const showDone = params.get('showDone') === '1'; const setShowDone = (value: boolean) => set('showDone', value ? '1' : '');
  const filtering = ['q','topics','person','role','priority','type','mine','overdue','blocked','status'].some(k => !!params.get(k));
  const finishControl = useFinishRequirements();
  const timezone = useMe().data?.timezone || 'Asia/Shanghai';
  const update = useAction(async ({ kind, id, status, reason }: { kind: string; id: string; status: string; reason?: string }) => { try { return await api.patch(`/api/${kind}/${id}`, { status, reason }); } catch (error) { const message = errorMessage(error); throw new Error(`拖拽失败：${/[\u4e00-\u9fff]/.test(message) ? message : '请检查网络后重试'}`, { cause: error }); } });
  if (query.isLoading) return <Loading />; if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const mode = 'requirements'; const items: Item[] = query.data.requirements;
  const statuses = REQUIREMENT_STATUSES; const labels: Record<string,string> = REQUIREMENT_STATUS_LABELS;
  const group = params.get('group') ?? ''; const groups = new Map<string, Item[]>();
  for (const item of items) { const keys = group === 'topic' ? [item.topic?.name ?? '未归类'] : group === 'owner' ? item.members.filter((m, i, all) => all.findIndex(x => x.user.id === m.user.id) === i).map(m => m.user.name) : group === 'role' ? item.members.map(m => m.role).filter((r): r is string => !!r) : ['全部']; for (const key of new Set(keys.length ? keys : ['未指定'])) groups.set(key, [...(groups.get(key) ?? []), item]); }
  if (!groups.size) groups.set('全部', []);
  return <div className="min-w-0"><div className="flex flex-wrap items-center gap-2 pt-4"><FilterSelect label="不分泳道" value={group ? [group] : []} options={[{value:"topic",label:"按 Topic"}]} onChange={v => set("group",v[0] ?? "")}/></div>
    <Filters params={params} set={set} topicId={topicId}/>{finishControl.dialog}
    <div className="overflow-x-auto pb-4">{[...groups].map(([name, groupItems]) => <section key={name} className="mb-5">{group && <h3 className="mb-2 text-sm font-semibold">{name}</h3>}<div className="flex min-w-max gap-3">{statuses.map(status => { const all = groupItems.filter(i => i.status === status); const ended = ['done', 'cancelled'].includes(status); const shown = ended && !showDone && !filtering && all.length > FOLD_PAGE ? [] : all; return <div key={status} onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('ring-2', 'ring-primary-400', 'bg-primary-50'); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove('ring-2', 'ring-primary-400', 'bg-primary-50'); }} onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('ring-2', 'ring-primary-400', 'bg-primary-50'); try { const payload = JSON.parse(e.dataTransfer.getData('text/plain')) as { id: string; kind: string }; if (payload.kind === mode) { if (status === 'done') { const req = query.data.requirements.find(r => r.id === payload.id); if (req) finishControl.finish([req.id], req.taskCounts.open); return; } const reason = ['paused', 'cancelled'].includes(status) ? window.prompt(`请输入${labels[status]}原因`) : undefined; if (reason === null) return; if (reason !== undefined && !reason.trim()) { window.alert('请填写变更原因'); return; } update.mutate({ ...payload, status, reason }); } } catch { /* 非看板拖拽 */ } }} className="w-[280px] rounded-card bg-canvas p-3"><button type="button" onClick={() => set('status', params.get('status') === status ? '' : status)} className="mb-3 flex w-full items-center justify-between px-1 text-sm font-medium text-ink-2"><span className="flex items-center gap-2"><StatusDot status={status}/>{labels[status]} </span></button><div className="space-y-2"><FoldList items={shown} pageSize={FOLD_PAGE} filtered={filtering} render={i => <Card key={i.id} item={i} timezone={timezone} finish={finishControl.finish} />}/></div>{ended && all.length > FOLD_PAGE && !filtering && <button className="mt-2 text-xs text-primary-600" onClick={() => setShowDone(!showDone)}>{showDone ? '收起已结束' : '展开已结束'}</button>}</div>; })}</div></section>)}</div>{items.length === 0 && <EmptyState compact icon="search" title="没有符合筛选条件的事项" />}</div>;
}

type PageLevel = 'requirements' | 'childTasks' | 'standaloneTasks';

type GanttRow =
  | { kind: 'group'; key: string; name: string; open: boolean }
  | { kind: 'item'; key: string; item: Item; task: boolean }
  | { kind: 'more'; key: string; bucket: string; count: number; next: number; level: PageLevel; owner: string }
  | { kind: 'section'; key: string; bucket: string; open: boolean; label: string; shortLabel: string; count: number };

export function Gantt({ topicId }: { topicId?: string }) {
  return <RecentGantt key={topicId ?? 'global'} topicId={topicId} />;
}

function RecentGantt({ topicId }: { topicId?: string }) {
  const { params, set, query } = useAggregate(topicId, true);
  const finishControl = useFinishRequirements();
  const timezone = useMe().data?.timezone || 'Asia/Shanghai';
  const today = localDate(new Date(), timezone);
  const scope = `gantt:${topicId ?? 'global'}`;
  const [expanded, setExpanded] = useFoldState<Record<string, boolean>>(scope + ':tasks', {}, true);
  const [groupsClosed, setGroupsClosed] = useFoldState<Record<string, boolean>>(scope + ':groups', {}, true);
  const [limits, setLimits] = useFoldState<Record<string, number>>(scope + ':limits', {});
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 900, height: 700, top: 0 });
  useEffect(() => {
    if (!container) return;
    const measure = () => setViewport(v => ({ ...v, width: container.clientWidth, height: container.clientHeight, top: container.scrollTop }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  const [preferredWidth, setPreferredWidth] = useState(() => Math.max(240, Math.min(600, Number(localStorage.getItem('vspace-gantt-name-width')) || 360)));
  const nameWidth = ganttNameWidth(viewport.width, preferredWidth);
  const resizeNames = (e: PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    const start = e.clientX;
    const move = (ev: globalThis.PointerEvent) => setPreferredWidth(Math.max(240, Math.min(600, nameWidth + ev.clientX - start)));
    const end = () => window.removeEventListener('pointermove', move);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
  };
  useEffect(() => { localStorage.setItem('vspace-gantt-name-width', String(preferredWidth)); }, [preferredWidth]);
  const trackWidth = Math.max(1, viewport.width - nameWidth);
  const camera = useGanttViewport(today, container, trackWidth);
  useTimelineGestures(container, nameWidth, camera);
  const { view, focusDate } = camera;
  const days = view.days;
  const range = useMemo(() => viewRange(view), [view]);
  const unit = trackWidth / days;
  const x = (day: string) => dayDifference(day, range.start) * unit;
  const widthOf = (span: DateWindow) => (dayDifference(span.end, span.start) + 1) * unit;
  const update = useAction(({ item, patch }: { item: Item; patch: Record<string, string> }) => api.patch('/api' + link(item), patch));
  const resize = (e: PointerEvent<HTMLSpanElement>, item: Item, field: 'plannedStartDate' | 'dueDate') => {
    const originalDate = item[field];
    if (!originalDate) return;
    e.preventDefault();
    e.stopPropagation();
    const begin = e.clientX;
    window.addEventListener('pointerup', (event) => {
      const shift = Math.round((event.clientX - begin) / unit);
      if (shift) update.mutate({ item, patch: { [field]: shiftDay(originalDate, shift) } });
    }, { once: true });
  };

  const grouping = topicId ? 'topic' : params.get('group') ?? 'topic';
  const closedStatus = params.get('status') === 'done' || params.get('status') === 'cancelled';
  const showDone = params.get('showDone') === '1' || closedStatus;
  const filtered = ['q','person','role','priority','type','status','mine','overdue','blocked','unfinished'].some(k => !!params.get(k));
  const parents = useQuery({
    queryKey: ['gantt-parent-context', topicId ?? 'all'],
    enabled: filtered,
    queryFn: () => api.get<Data>('/api/aggregate', { topicIds: topicId ? [topicId] : undefined, includeTasks: true, includeActivityDates: true }),
  });
  const data = useMemo(() => {
    const tree = ganttTree(query.data ?? { requirements: [], tasks: [] }, filtered ? parents.data : undefined, range, timezone, showDone);
    const groups = new Map<string, Req[]>();
    for (const req of tree.requirements) {
      const owners = req.members.filter(member => member.duty === 'owner').map(member => member.user.name);
      const names = topicId ? [''] : grouping === 'owner' ? (owners.length ? owners : ['未指定']) : [req.topic?.name ?? '未归类'];
      for (const name of new Set(names)) {
        const list = groups.get(name) ?? [];
        list.push(req);
        groups.set(name, list);
      }
    }
    return { ...tree, groups };
  }, [query.data, parents.data, topicId, filtered, grouping, showDone, range, timezone]);
  const isExpanded = (id: string) => expanded[id] ?? (filtered && data.childMatches.has(id));
  const [childSections, setChildSections] = useFoldState<Record<string, boolean>>(scope + ':sections', {}, true);
  const [activeParents, setActiveParents] = useState<Set<string>>(() => new Set());
  function retainParent(id: string, retain: boolean) {
    setActiveParents(previous => {
      const next = new Set(previous);
      if (retain) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  const rows: GanttRow[] = [];
  function more(bucket: string, remaining: number, next: number, level: PageLevel, owner: string) {
    if (remaining > 0) rows.push({ kind: 'more', key: 'more:' + bucket, bucket, count: remaining, next, level, owner });
  }
  function groupRow(name: string) {
    const open = !groupsClosed[name];
    rows.push({ kind: 'group', key: 'group:' + name, name, open });
    return open;
  }
  function taskRows(tasks: Task[], bucket: string, owner: string) {
    const count = limits[bucket] ?? TASK_FOLD_PAGE;
    for (const task of tasks.slice(0, count)) rows.push({ kind: 'item', key: bucket + ':' + task.id, item: task, task: true });
    more(bucket, tasks.length - count, count + TASK_FOLD_PAGE, 'childTasks', owner);
  }
  function taskSection(tasks: Task[], bucket: string, label: string, shortLabel: string, owner: string) {
    if (!tasks.length) return;
    const open = !!childSections[bucket];
    rows.push({ kind: 'section', key: 'section:' + bucket, bucket, open, label, shortLabel, count: tasks.length });
    if (open) taskRows(tasks, bucket, owner + ' · ' + label);
  }
  const groupLimit = topicId ? FOLD_PAGE : 3;
  for (const [name, requirements] of [...data.groups].sort(([a], [b]) => a.localeCompare(b, 'zh'))) {
    if (!topicId && !groupRow(name)) continue;
    const bucket = 'req:' + name;
    const page = visibleRequirements(requirements, data.recent, activeParents, limits[bucket], groupLimit, filtered);
    for (const req of page.visible) {
      rows.push({ kind: 'item', key: name + ':req:' + req.id, item: req, task: false });
      if (!isExpanded(req.id)) continue;
      const children = data.children.get(req.id) ?? [];
      const matched = filtered ? children.filter(task => data.matchedTasks.has(task.id)) : children;
      const key = name + ':task:' + req.id;
      taskRows(showDone ? matched : matched.filter(task => !closed(task)), key, req.title);
      if (!showDone) taskSection(matched.filter(closed), key + ':ended', '已完成 / 已取消任务', '已结束', req.title);
      if (filtered) taskSection(children.filter(task => !data.matchedTasks.has(task.id)), key + ':other', '其他子任务', '其他', req.title);
    }
    more(bucket, page.remaining, page.count + groupLimit, 'requirements', name || requirements[0]?.topic?.name || '当前 Topic');
  }
  if (data.standalone.length && groupRow('独立任务')) {
    const key = 'standalone';
    const count = limits[key] ?? (filtered ? TASK_FOLD_PAGE : Math.min(TASK_FOLD_PAGE, data.standalone.filter(t => data.currentTasks.has(t.id)).length));
    for (const task of data.standalone.slice(0, count)) rows.push({ kind: 'item', key: key + ':' + task.id, item: task, task: true });
    more(key, data.standalone.length - count, count + TASK_FOLD_PAGE, 'standaloneTasks', '独立任务');
  }
  function setAll(open: boolean) {
    if (open) {
      const visibleIds: string[] = [];
      for (const [name, requirements] of data.groups) {
        const { visible } = visibleRequirements(requirements, data.recent, activeParents, limits['req:' + name], groupLimit, filtered);
        visibleIds.push(...visible.filter(r => data.children.has(r.id)).map(r => r.id));
      }
      setExpanded(previous => ({ ...previous, ...Object.fromEntries(visibleIds.map(id => [id, true])) }));
      setGroupsClosed({});
    } else {
      setActiveParents(new Set());
      setChildSections({});
      setExpanded(Object.fromEntries([...data.children.keys()].map(id => [id, false])));
      setGroupsClosed(Object.fromEntries([...data.groups.keys(), '独立任务'].map(name => [name, true])));
    }
  }
  const axis = useMemo(() => timelineTicks(view, trackWidth, today), [view, trackWidth, today]);
  const origin = Math.floor(view.start);
  const gridStops = axis.labels.flatMap(({ day }) => {
    const left = (day - origin) * unit;
    return [`transparent ${left}px`, `var(--color-line) ${left}px ${left + 1}px`, `transparent ${left + 1}px`];
  });
  const planeStyle = {
    width: `calc(100% + ${unit}px)`,
    transform: 'translateX(var(--gantt-pan, 0px))',
    backgroundImage: gridStops.length ? `linear-gradient(to right, ${gridStops.join(', ')})` : undefined,
  };
  const todayLeft = x(today);
  const todayLabelLeft = Math.max(0, Math.min(trackWidth - 29, todayLeft));
  const atPreset = (length: number) => days === length && Number.isInteger(view.start) && range.end === today;
  const first = Math.max(0, Math.floor(viewport.top / 40) - 6);
  const last = Math.min(rows.length, Math.ceil((viewport.top + viewport.height) / 40) + 6);
  function controlRow(r: Extract<GanttRow, { kind: 'more' | 'section' }>) {
    const nested = r.kind === 'section' || r.level === 'childTasks';
    const compact = nameWidth < 200;
    const padding = r.kind === 'section' ? 'pl-6' : nested ? 'pl-10' : 'pl-2';
    const focus = 'rounded-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary-600';
    const noun = r.kind === 'more' && r.level === 'requirements' ? '需求' : '任务';
    const description = r.kind === 'more' ? `显示更多${noun}（剩余 ${r.count}） · ${r.owner}` : `${r.label}（${r.count}）`;

    return <div className="flex h-10 border-b border-line" data-gantt-control-row={r.kind === 'more' ? r.level : 'section'}>
      <div style={{ width: nameWidth }} className={`relative flex shrink-0 items-center overflow-hidden border-r border-line pr-1 ${padding}`}>
        {nested && <span aria-hidden="true" className={`pointer-events-none absolute left-[18px] top-0 h-1/2 rounded-bl-sm border-b border-l border-line ${r.kind === 'section' ? 'w-2' : 'w-4'}`}/>}
        {r.kind === 'more' ? (
          <button type="button" aria-label={description} title={description}
            className={`inline-flex h-8 max-w-full items-center gap-1 whitespace-nowrap text-xs ${focus} ${nested
              ? 'px-1 text-ink-2 hover:bg-canvas hover:text-primary-700'
              : 'bg-primary-50 px-1.5 font-medium text-primary-700 hover:bg-primary-100'}`}
            onClick={() => setLimits(old => ({ ...old, [r.bucket]: r.next }))}>
            {!nested && <Icon name="chevronDown" size={12} className="shrink-0"/>}
            <span>{compact ? '更多' : '显示更多'}{noun}</span>
            <span className="shrink-0 text-[11px] font-normal tabular-nums text-ink-3">{compact ? '余' : '剩余 '}{r.count}</span>
          </button>
        ) : (
          <button type="button" aria-expanded={r.open} aria-label={description} title={description}
            className={`inline-flex h-8 min-w-0 items-center gap-1 px-1 text-xs text-ink-2 hover:bg-canvas ${focus}`}
            onClick={() => setChildSections(old => ({ ...old, [r.bucket]: !r.open }))}>
            <Icon name={r.open ? 'chevronDown' : 'chevronRight'} size={12} className="shrink-0"/>
            <span className="truncate">{compact ? r.shortLabel : r.label}</span>
            <span className="shrink-0 tabular-nums text-ink-3">{r.count}</span>
          </button>
        )}
      </div>
      <div data-gantt-timeline aria-hidden="true" className="relative min-w-0 flex-1 cursor-grab touch-pan-y overflow-clip active:cursor-grabbing">
        <div className="absolute inset-y-0 left-0" style={planeStyle}>
          {axis.todayVisible && <span className="pointer-events-none absolute inset-y-0 bg-primary-100/50" style={{ left: todayLeft, width: Math.max(1, unit) }}/>}
        </div>
      </div>
    </div>;
  }
  function row(item: Item, task: boolean) {
    const span = data.tracks.get(item.id);
    const bar = span && (data.spans.has(item.id) || span.kind === 'recorded') ? clipDates(span, range) : null;
    const edge = span && !bar ? [span.start, span.end].sort((a,b) =>
      Math.min(Math.abs(dayDifference(a, range.start)), Math.abs(dayDifference(a, range.end))) -
      Math.min(Math.abs(dayDifference(b, range.start)), Math.abs(dayDifference(b, range.end)))
    )[0] : null;
    const canExpand = (data.children.get(item.id)?.length ?? 0) > 0;
    const owners = !task && isReq(item);
    const subject = span?.kind === 'recorded' ? '记录的执行时间' : span?.kind === 'actual' ? '活动' : '计划';
    const when = span && (span.start === span.end ? span.start : `${span.start} 至 ${span.end}`);
    const title = [item.title, label(item), when && `${subject} ${when}`, ...item.members.filter(m => m.duty === 'owner').map(m => m.user.name)].filter(Boolean).join('\n');
    const color = closed(item) ? 'bg-success' : span?.kind === 'actual' ? 'bg-primary-400' : 'bg-primary-600';
    return <div data-gantt-row={task ? 'task' : 'requirement'} data-item-id={item.id} className="flex h-10 border-b border-line">
      <div style={{ width: nameWidth }} className={`group/row relative flex shrink-0 items-center gap-1 overflow-hidden border-r border-line px-2 text-xs ${task ? 'pl-6' : ''}`}>
        {task && !isReq(item) && item.requirement && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-[18px] border-l border-line"/>}
        {canExpand ? <button type="button" aria-label={isExpanded(item.id) ? '收起任务' : '展开任务'} title={`${isExpanded(item.id) ? '收起' : '展开'} ${data.children.get(item.id)!.length} 个任务`} aria-expanded={isExpanded(item.id)} className="inline-flex h-8 min-w-6 shrink-0 items-center justify-center gap-0.5 rounded text-ink-2 hover:bg-line-2" onClick={() => {
          const open = !isExpanded(item.id);
          setExpanded(old => ({ ...old, [item.id]: open }));
          retainParent(item.id, open);
        }}>{isExpanded(item.id) ? '▾' : '▸'}<span className="text-[10px] tabular-nums">{data.children.get(item.id)!.length}</span></button> : <span className="w-4 shrink-0"/>}
        <Link to={link(item)} title={item.title} className="min-w-0 flex-1 truncate hover:text-primary-600">{item.title}</Link>
        <span className="hidden sm:contents"><People item={item} ownersOnly/></span>
        {owners && !closed(item) && <span className="hidden group-hover/row:inline focus-within:inline"><FinishMenu onFinish={() => finishControl.finish([item.id], item.taskCounts.open)}/></span>}
        <span className="hidden shrink-0 items-center gap-1 text-ink-3 sm:flex"><StatusDot status={item.status}/>{label(item)}</span>
      </div>
      <div data-gantt-timeline className="relative min-w-0 flex-1 cursor-grab touch-pan-y select-none overflow-clip active:cursor-grabbing">
        {!span && <span className="absolute inset-y-0 left-2 z-[1] flex items-center text-[11px] text-ink-3">未排期</span>}
        {edge && <button type="button" data-gantt-control title={`定位到 ${edge} · ${subject}`} onClick={() => {
          if (!isReq(item) && item.requirement) retainParent(item.requirement.id, true);
          focusDate(edge);
        }} className={`absolute inset-y-0 z-[1] my-auto h-6 rounded bg-white/90 px-1.5 text-[11px] text-primary-600 hover:bg-primary-50 ${edge < range.start ? 'left-1' : 'right-1'}`}>{edge < range.start ? '← ' : ''}{edge}{edge > range.end ? ' →' : ''}</button>}
        <div className="absolute inset-y-0 left-0" style={planeStyle}>
          {axis.todayVisible && <span className="pointer-events-none absolute inset-y-0 bg-primary-100/50" style={{ left: todayLeft, width: Math.max(1, unit) }}/>}
          {bar && span && <div data-track-kind={span.kind} title={title} className={`absolute ${task ? 'top-4 h-2.5' : 'top-2.5 h-5'} rounded ${span.kind === 'recorded' ? 'border border-dashed border-ink-3 bg-line-2' : color} ${span.kind === 'open' ? 'border border-dashed border-primary-700' : ''}`}
            style={{ left: x(bar.start), width: Math.max(2, widthOf(bar)), ...(span.kind === 'actual' ? { backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 5px, rgba(255,255,255,.3) 5px 7px)' } : {}) }}
            onMouseEnter={event => setTip({ text: title, x: Math.min(event.clientX, window.innerWidth - 270), y: Math.min(event.clientY + 12, window.innerHeight - 140) })} onMouseLeave={() => setTip(null)}>
            <Link to={link(item)} aria-label={`打开${item.title}`} className="absolute inset-0"/>
            {span.kind === 'planned' && span.start === bar.start && <span data-gantt-resize title="拖动调整计划开始" className="absolute inset-y-0 left-0 w-2 cursor-ew-resize" onPointerDown={e => resize(e, item, 'plannedStartDate')}/>}
            {span.kind === 'planned' && span.end === bar.end && <span data-gantt-resize title="拖动调整截止日期" className="absolute inset-y-0 right-0 w-2 cursor-ew-resize" onPointerDown={e => resize(e, item, 'dueDate')}/>}
          </div>}
          {item.dueDate && span && item.dueDate >= range.start && item.dueDate <= range.end && <span title={`截止 ${item.dueDate}`} className="pointer-events-none absolute top-4 h-2 w-2 rotate-45 bg-amber-500" style={{ left: Math.max(1, x(item.dueDate) + unit / 2 - 4) }}/>}
        </div>
      </div>
    </div>;
  }
  if (query.isLoading || (filtered && parents.isLoading)) return <Loading/>;
  if (query.isError || !query.data || (filtered && parents.isError)) return <ErrorState error={query.error ?? parents.error} onRetry={() => { void query.refetch(); if (filtered) void parents.refetch(); }}/>;
  return <div className="min-w-0">
    <div className="flex flex-wrap items-center gap-2 pt-4">
      <div role="group" aria-label="甘特时间范围" className="inline-flex rounded-lg border border-line p-0.5">
        {([7,30] as const).map(n => <button type="button" key={n} aria-pressed={atPreset(n)} className={`rounded-md px-3 py-1 text-sm ${atPreset(n) ? 'bg-primary-50 font-medium text-primary-700' : 'text-ink-2'}`} onClick={() => camera.preset(n)}>近 {n} 天</button>)}
      </div>
      <div role="group" aria-label="移动时间轴" className="inline-flex items-center gap-1">
        <button type="button" className={filterButton} aria-label="向前平移" title="向前平移" onClick={() => camera.pan(-days)}>‹</button>
        <button type="button" className={filterButton} onClick={() => camera.preset(days)}>回到今天</button>
        <button type="button" className={filterButton} aria-label="向后平移" title="向后平移" onClick={() => camera.pan(days)}>›</button>
      </div>
      <div role="group" aria-label="时间轴缩放" className="inline-flex items-center gap-1">
        <button type="button" className={filterButton} aria-label="缩小时间轴" disabled={days === maxZoomDays} onClick={() => camera.zoom(Math.ceil(days * 1.5))}>−</button>
        <input type="range" aria-label="缩放时间轴" aria-valuetext={`显示 ${days} 天`} title={`显示 ${days} 天`} className="w-16 cursor-ew-resize accent-primary-600 sm:w-20" min={0} max={100} step="any"
          value={100 * (1 - Math.log(days) / Math.log(maxZoomDays))} onChange={e => camera.zoom(maxZoomDays ** (1 - Number(e.target.value) / 100))}/>
        <button type="button" className={filterButton} aria-label="放大时间轴" disabled={days === 1} onClick={() => camera.zoom(Math.max(1, Math.floor(days / 1.5)))}>＋</button>
      </div>
      <span className="text-xs tabular-nums text-ink-3">{range.start.replaceAll('-', '/')} – {range.end.replaceAll('-', '/')}</span>
      {!topicId && <FilterSelect label="按 Topic" value={[grouping]} options={[{value:'topic',label:'按 Topic'},{value:'owner',label:'按成员'}]} onChange={v => set('group',v[0] ?? 'topic')}/>}
      <button type="button" className={filterButton} onClick={() => setAll(true)}>全部展开</button>
      <button type="button" className={filterButton} onClick={() => setAll(false)}>全部收起</button>
      {!closedStatus && <Checkbox checked={showDone} onChange={v => set('showDone', v ? '1' : '')} label="显示已完成"/>}
      <span className="ml-auto"><Popover button="ⓘ" buttonTitle="甘特图图例" buttonClassName="cursor-help text-ink-3" align="end">{() => <div className="space-y-2 p-3 text-xs text-ink-2"><p>实色条表示计划，虚线表示仅设定了一个计划日期。</p><p>斜纹表示有记录的活动日期，细虚线表示任务登记的执行时间，菱形表示截止日期。</p><p>左右拖动或横向滚动可平移。拖动缩放滑杆、双指捏合或按住 Ctrl / ⌘ 滚轮可缩放。</p></div>}</Popover></span>
    </div>
    <Filters params={params} set={set} topicId={topicId} gantt/>{finishControl.dialog}
    <div ref={setContainer} className="max-h-[70vh] overflow-y-auto rounded-card border border-line" onScroll={e => {
      const top = e.currentTarget.scrollTop;
      setViewport(v => Math.abs(top - v.top) >= 100 ? { ...v, top } : v);
      setTip(null);
    }}>
      <div className="sticky top-0 z-20 flex h-12 border-b border-line bg-canvas">
        <div data-name-header className="relative flex shrink-0 items-center border-r border-line px-3 text-xs font-medium" style={{ width: nameWidth }}>
          <span className="sm:hidden">名称</span><span className="hidden sm:inline">名称 / 负责人 / 状态</span>
          <span role="separator" aria-label="拖动调整名称列宽度" onPointerDown={resizeNames} className="absolute inset-y-0 right-0 hidden w-2 cursor-col-resize sm:block"/>
        </div>
        <div data-gantt-timeline role="region" aria-label="时间轴，可用方向键平移和加减键缩放" tabIndex={0} className="relative min-w-0 flex-1 cursor-grab touch-pan-y select-none overflow-clip focus-visible:outline-primary-500 active:cursor-grabbing"
          onKeyDown={e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') camera.pan((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? days : 1));
            else if (e.key === '+' || e.key === '=') camera.zoom(Math.max(1, Math.floor(days / 1.5)));
            else if (e.key === '-') camera.zoom(Math.ceil(days * 1.5));
            else if (e.key === 'Home') camera.preset(days);
            else return;
            e.preventDefault();
          }}>
          <div className="absolute inset-y-0 left-0" style={planeStyle}>
            {axis.labels.map(({ day, text, weekday }) => {
              const left = (day - origin) * unit;
              if (!axis.daily && axis.todayVisible && left + 38 > todayLabelLeft && left < todayLabelLeft + 30) return null;
              const isToday = axis.todayVisible && day - view.start === axis.todayIndex;
              return <span key={day} className={`pointer-events-none absolute inset-y-0 flex flex-col justify-center whitespace-nowrap text-[11px] ${axis.daily ? 'items-center' : 'pl-1'} ${isToday ? 'bg-primary-100/60 font-semibold text-primary-700' : 'text-ink-3'}`} style={{ left, width: axis.daily ? unit : undefined }}>
                {axis.daily && <span>{isToday ? '今天' : weekday}</span>}<span>{text}</span>
              </span>;
            })}
          </div>
          {!axis.daily && axis.todayVisible && <span className="pointer-events-none absolute inset-y-0 flex items-center bg-canvas px-1 text-xs font-medium text-primary-700"
            style={{ left: `clamp(0px, calc(${todayLeft}px + var(--gantt-pan, 0px)), ${Math.max(0, trackWidth - 29)}px)` }}>今天</span>}
        </div>
      </div>
      <div className="relative" style={{ height: rows.length * 40 }}>
        {rows.slice(first, last).map((r, index) => <div key={r.key} className="absolute inset-x-0" style={{ top: (first + index) * 40 }}>
          {r.kind === 'group' ? <button aria-expanded={r.open} className="h-10 w-full bg-canvas px-3 text-left text-sm font-medium" onClick={() => setGroupsClosed(old => ({ ...old, [r.name]: r.open }))}>{r.open ? '▾' : '▸'} {r.name}</button>
           : r.kind === 'more' || r.kind === 'section' ? controlRow(r)
           : row(r.item, r.task)}
        </div>)}
      </div>
      {rows.length === 0 && <div data-gantt-timeline className="touch-pan-y select-none"><EmptyState compact icon="calendar" title="此时段没有符合条件的排期或进展" action={<button className="text-sm text-primary-600" onClick={() => camera.preset(30)}>查看近 30 天</button>}/></div>}
    </div>
    {tip && createPortal(<div role="tooltip" className="pointer-events-none fixed z-50 w-64 whitespace-pre-line rounded-md border border-line bg-white p-3 text-xs leading-5 text-ink shadow-lg" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>, document.body)}
  </div>;
}

export function BoardPage() {
  return (
    <>
      <h1 className="text-xl font-semibold">看板</h1>
      <p className="mt-1 text-sm text-ink-3">查看事项进展与风险</p>
      <Board />
    </>
  );
}
export function GanttPage() {
  return (
    <>
      <h1 className="text-xl font-semibold">甘特图</h1>
      <p className="mt-1 text-sm text-ink-3">在时间线上查看排期与实际进展</p>
      <Gantt />
    </>
  );
}
