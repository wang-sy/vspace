import { useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { REQUIREMENT_STATUSES, REQUIREMENT_STATUS_LABELS, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import type { RequirementDetail, RequirementSummary, TaskSummary } from '@vspace/core/contracts';
import { cardTasks, isActiveRequirement, isRecentlyClosed, isRecentlyClosedGantt, scheduleSort, ganttInterval, ganttCoverage, ganttBarWidth, dayDifference } from './progress-logic.ts';
import { api, errorMessage } from '../lib/api.ts';
import { useAction, useMe, useTopics, useUsers } from '../lib/hooks.ts';
import { Avatar, Checkbox, EmptyState, ErrorState, Loading, PriorityMark, StatusDot } from '../components/ui.tsx';
import { Picker, Popover, SelectControl, filterButton } from '../components/Picker.tsx';
import { UndatedBadge } from '../components/UndatedBadge.tsx';
import { useFinishRequirements } from '../components/FinishRequirement.tsx';

type Dates = { actualStartAt: string | null; actualDoneAt: string | null };
type Req = RequirementSummary & Dates;
type Task = TaskSummary & Dates;
type Item = Req | Task;
type Data = { requirements: Req[]; tasks: Task[] };
const date = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

function useAggregate(topicId?: string) {
  const [params, setParams] = useSearchParams();
  const set = (key: string, value: string) => { const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); setParams(next, { replace: true }); };
  const filter = { topicIds: topicId ? [topicId] : params.get('topics')?.split(',').filter(Boolean), memberId: params.get('person'), role: params.get('role'), status: params.get('status')?.split(','), priority: params.get('priority')?.split(','), type: params.get('type')?.split(','), mine: params.get('mine') === '1', overdue: params.get('overdue') === '1', blocked: params.get('blocked') === '1', unfinished: params.get('unfinished') === '1', query: params.get('q'), includeTasks: true };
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
  const [expanded, setExpanded] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const details = useQuery({ queryKey: ['requirement', item.id], queryFn: () => api.get<RequirementDetail>(`/api/requirements/${item.id}`), enabled: expanded });
  const update = useAction(({ id, status }: { id: string; status: string }) => api.patch(`/api/tasks/${id}`, { status }));
  const tasks = details.data?.tasks ?? [];
  const { open, finished } = cardTasks(tasks, closed(item));
  return <div draggable onDragStart={e => { e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, kind: 'requirements' })); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('opacity-50'); }} onDragEnd={e => e.currentTarget.classList.remove('opacity-50')} className="group rounded-control border border-line bg-white p-4 shadow-card transition-colors hover:border-primary-200">
    <div className="flex items-start gap-1"><Link to={link(item)} className="line-clamp-2 min-w-0 flex-1 text-sm font-medium text-ink">{item.title}</Link>{isReq(item) && !closed(item) && <span className="opacity-0 group-hover:opacity-100 focus-within:opacity-100"><FinishMenu onFinish={() => finish([item.id], item.taskCounts.open)}/></span>}</div>
    <div className="mt-2 text-xs text-ink-3">{item.topic?.name ?? '未归类'} · <PriorityMark priority={item.priority} showLow /> {item.blocked && <span className="text-red-600">· 阻塞</span>}</div>
    <div className="mt-3 flex items-center gap-2"><People item={item} /><span className="ml-auto"/><span className={`text-xs ${item.dueDate && item.dueDate < localDate(new Date(), timezone) && !closed(item) ? 'text-red-600' : 'text-ink-3'}`}>{item.dueDate}</span>{isReq(item) && <button type="button" aria-expanded={expanded} className="shrink-0 text-xs text-ink-3" onClick={() => setExpanded(!expanded)}>{expanded ? '▾' : '▸'} 任务 {item.taskCounts.done}/{item.taskCounts.total}</button>}</div>
    {isReq(item) && <div onDragStart={e => e.stopPropagation()}>
      {expanded && <div className="mt-2 space-y-2">{details.isLoading && <span className="text-xs text-ink-3">加载中</span>}{details.isError && <button type="button" onClick={() => void details.refetch()}>加载失败，重试</button>}{open.map(t => <div key={t.id} className="flex items-center gap-1 text-xs"><Link className="min-w-0 flex-1 truncate" to={`/tasks/${t.id}`}>{t.title}</Link><People item={t} /><SelectControl label={`修改任务 ${t.title} 状态`} value={t.status} onChange={status => update.mutate({ id: t.id, status })} options={Object.entries(TASK_STATUS_LABELS).map(([value, label]) => ({ value, label }))} /></div>)}{finished.length > 0 && <><button type="button" className="text-xs text-ink-3" onClick={() => setShowClosed(!showClosed)}>{showClosed ? '▾' : '▸'} 已完成 {finished.length} 项</button>{showClosed && finished.map(t => <Link key={t.id} className="block text-xs text-ink-3" to={`/tasks/${t.id}`}>{t.title}</Link>)}</>}</div>}
    </div>}
  </div>;
}

export function Board({ topicId }: { topicId?: string }) {
  const { params, set, query } = useAggregate(topicId); const [showDone, setShowDone] = useState(false);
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
    <div className="overflow-x-auto pb-4">{[...groups].map(([name, groupItems]) => <section key={name} className="mb-5">{group && <h3 className="mb-2 text-sm font-semibold">{name}</h3>}<div className="flex min-w-max gap-3">{statuses.map(status => { const all = groupItems.filter(i => i.status === status); const shown = ['done', 'cancelled'].includes(status) && !showDone ? all.filter(i => isRecentlyClosed(i.closedAt)) : all; return <div key={status} onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('ring-2', 'ring-primary-400', 'bg-primary-50'); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove('ring-2', 'ring-primary-400', 'bg-primary-50'); }} onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('ring-2', 'ring-primary-400', 'bg-primary-50'); try { const payload = JSON.parse(e.dataTransfer.getData('text/plain')) as { id: string; kind: string }; if (payload.kind === mode) { if (status === 'done') { const req = query.data.requirements.find(r => r.id === payload.id); if (req) finishControl.finish([req.id], req.taskCounts.open); return; } const reason = ['paused', 'cancelled'].includes(status) ? window.prompt(`请输入${labels[status]}原因`) : undefined; if (reason === null) return; if (reason !== undefined && !reason.trim()) { window.alert('请填写变更原因'); return; } update.mutate({ ...payload, status, reason }); } } catch { /* 非看板拖拽 */ } }} className="w-[280px] rounded-card bg-canvas p-3"><button type="button" onClick={() => set('status', params.get('status') === status ? '' : status)} className="mb-3 flex w-full items-center justify-between px-1 text-sm font-medium text-ink-2"><span className="flex items-center gap-2"><StatusDot status={status}/>{labels[status]} <span className="text-xs text-ink-3">{all.length}</span></span></button><div className="space-y-2">{shown.map(i => <Card key={i.id} item={i} timezone={timezone} finish={finishControl.finish} />)}</div>{['done', 'cancelled'].includes(status) && all.length > shown.length && <button className="mt-2 text-xs text-primary-600" onClick={() => setShowDone(true)}>显示全部</button>}{['done', 'cancelled'].includes(status) && showDone && <button className="mt-2 text-xs text-primary-600" onClick={() => setShowDone(false)}>只显示最近 7 天</button>}</div>; })}</div></section>)}</div>{items.length === 0 && <EmptyState compact icon="search" title="没有符合筛选条件的事项" />}</div>;
}

export function Gantt({ topicId }: { topicId?: string }) {
  const finishControl = useFinishRequirements();
  const { params, set, query } = useAggregate(topicId); const storageKey = `vspace-gantt-expanded-${topicId ?? 'global'}`; const [overrides, setOverrides] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(storageKey) || '{}') as Record<string, boolean>; } catch { return {}; } }); const [showDone, setShowDone] = useState(false); const [collapsed, setCollapsed] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(`${storageKey}-groups`) || '[]') as string[]); } catch { return new Set(); } }); const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null); const scroll = useRef<HTMLDivElement>(null); const [viewport, setViewport] = useState({ top: 0, height: 700, left: 0, width: 1200 }); const pan = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const [nameWidth, setNameWidth] = useState(() => Math.max(240, Math.min(600, Number(localStorage.getItem('vspace-gantt-name-width')) || 360)));
  const resizeNames = (e: PointerEvent<HTMLSpanElement>) => { e.preventDefault(); const start = e.clientX, width = nameWidth; const move = (ev: globalThis.PointerEvent) => setNameWidth(Math.max(240, Math.min(600, width + ev.clientX - start))); const up = () => { window.removeEventListener('pointermove', move); }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', up, { once: true }); };
  useEffect(() => { localStorage.setItem('vspace-gantt-name-width', String(nameWidth)); }, [nameWidth]);
  const timezone = useMe().data?.timezone || 'Asia/Shanghai';
  const localToday = localDate(new Date(), timezone);
  const today = () => localToday;
  const interval = (i: Item) => ganttInterval(i, localToday, timezone);
  const startOf = (i: Item) => interval(i)?.start ?? localToday;
  const endOf = (i: Item) => interval(i)?.end ?? startOf(i);
  const update = useAction(({ kind, id, patch }: { kind: string; id: string; patch: Record<string, string> }) => api.patch(`/api/${kind}/${id}`, patch));
  const requestedScale = params.get('scale'); const scale = requestedScale === 'week' || requestedScale === 'month' ? requestedScale : 'day'; const unit = scale === 'day' ? 36 : scale === 'week' ? 16 : 5;
  const origin = useMemo(() => { const d = new Date(`${localToday}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 365); return d.toISOString().slice(0, 10); }, [localToday]);
  const rangeDays = 730; const width = rangeDays * unit; const x = (s: string) => dayDifference(s.slice(0, 10), origin) * unit;
  const reset = () => { if (scroll.current) scroll.current.scrollLeft = Math.max(0, 351 * unit); };
  useEffect(() => { if (scroll.current) scroll.current.scrollLeft = Math.max(0, 351 * unit); }, [unit, query.isLoading]);
  const toggleGroup = (key: string) => setCollapsed(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  useEffect(() => { localStorage.setItem(storageKey, JSON.stringify(overrides)); }, [storageKey, overrides]);
  useEffect(() => { localStorage.setItem(`${storageKey}-groups`, JSON.stringify([...collapsed])); }, [storageKey, collapsed]);
  const isExpanded = (req: Req) => overrides[req.id] ?? isActiveRequirement(req);
  const setAll = (value: boolean) => { setOverrides(Object.fromEntries((query.data?.requirements ?? []).map(r => [r.id, value]))); if (value) setCollapsed(new Set()); };
  const resize = (e: PointerEvent<HTMLSpanElement>, item: Item, edge: 'start' | 'end') => { e.preventDefault(); e.stopPropagation(); const begin = e.clientX; const initial = edge === 'start' ? startOf(item) : (item.dueDate ?? endOf(item)); const onUp = (ev: globalThis.PointerEvent) => { window.removeEventListener('pointerup', onUp); const delta = Math.round((ev.clientX - begin) / unit); if (!delta) return; const d = new Date(`${initial}T12:00:00`); d.setDate(d.getDate() + delta); update.mutate({ kind: isReq(item) ? 'requirements' : 'tasks', id: item.id, patch: { [edge === 'start' ? 'plannedStartDate' : 'dueDate']: date(d) } }); }; window.addEventListener('pointerup', onUp, { once: true }); };
  const grouping = topicId ? 'topic' : params.get('group') ?? 'topic';
  const groups = useMemo(() => { const result = new Map<string, Req[]>(); for (const req of query.data?.requirements ?? []) { if (closed(req) && !showDone && !isRecentlyClosedGantt(req.closedAt)) continue; const keys = topicId ? [''] : grouping === 'owner' ? req.members.filter(m => m.duty === 'owner').map(m => m.user.name) : [req.topic?.name ?? '未归类']; for (const key of new Set(keys.length ? keys : ['未指定'])) { const list = result.get(key) ?? []; list.push(req); result.set(key, list); } } for (const list of result.values()) list.sort((a,b) => Number(closed(a)) - Number(closed(b)) || scheduleSort({ ...a, actualStartAt: null }, { ...b, actualStartAt: null }) || a.priority.localeCompare(b.priority)); return result; }, [query.data, grouping, topicId, showDone]);
  const taskMap = useMemo(() => { const result = new Map<string, Task[]>(); for (const t of query.data?.tasks ?? []) if (t.requirement) { const list = result.get(t.requirement.id) ?? []; list.push(t); result.set(t.requirement.id, list); } for (const list of result.values()) list.sort((a, b) => scheduleSort({ ...a, actualStartAt: a.actualStartAt ? localDate(a.actualStartAt, timezone) : null }, { ...b, actualStartAt: b.actualStartAt ? localDate(b.actualStartAt, timezone) : null })); return result; }, [query.data, timezone]);
  const coverageMap = useMemo(() => new Map([...taskMap].map(([id, tasks]) => [id, ganttCoverage(tasks, localToday, timezone)])), [taskMap, timezone, localToday]);
  const layout = useMemo(() => { const rows: ({ kind: 'group'; name: string; count: number } | { kind: 'item'; item: Item; task: boolean })[] = [];
    for (const [name, requirements] of [...groups.entries()].sort(([a],[b]) => a.localeCompare(b))) {
      if (!topicId) rows.push({ kind: 'group', name, count: requirements.length });
      if (!collapsed.has(name) || topicId) for (const req of requirements) { rows.push({ kind: 'item', item: req, task: false }); if (overrides[req.id] ?? isActiveRequirement(req)) for (const task of taskMap.get(req.id) ?? []) if (!closed(req) || closed(task)) rows.push({ kind: 'item', item: task, task: true }); }
    }
    const positions: number[] = []; let totalHeight = 0; for (const entry of rows) { positions.push(totalHeight); totalHeight += entry.kind === 'group' ? 36 : 40; } return { rows, positions, totalHeight };
  }, [groups, taskMap, collapsed, overrides, topicId]);
  const { rows, positions, totalHeight } = layout;
  const visibleStart = Math.max(0, Math.floor((viewport.left - nameWidth) / unit) - 40);
  const visibleEnd = Math.min(rangeDays, Math.ceil((viewport.left + viewport.width) / unit) + 40);
  const dateAt = (index: number) => { const d = new Date(`${origin}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + index); return d; };
  const days = Array.from({ length: visibleEnd - visibleStart }, (_, n) => { const index = visibleStart + n; const d = dateAt(index); return { index, d }; });
  const headerStarts = days.filter(({ d, index }) => index === visibleStart || (d.getUTCDate() === 1 && (scale !== 'month' || d.getUTCMonth() % 3 === 0)));
  const monthHeaders = headerStarts.map(({ d, index }) => { const month = scale === 'month' ? Math.floor(d.getUTCMonth() / 3) * 3 : d.getUTCMonth(); const firstDay = new Date(Date.UTC(d.getUTCFullYear(), month, 1)); const next = new Date(Date.UTC(d.getUTCFullYear(), month + (scale === 'month' ? 3 : 1), 1)); const start = Math.max(0, dayDifference(firstDay.toISOString().slice(0, 10), origin)); const end = Math.min(rangeDays, dayDifference(next.toISOString().slice(0, 10), origin)); return { key: index, left: start * unit, width: (end - start) * unit, text: scale === 'month' ? `${d.getUTCFullYear()} 年 Q${Math.floor(month / 3) + 1}` : `${d.getUTCFullYear()} 年 ${month+1} 月` }; });
  const weekendOffset = ((6 - new Date(`${origin}T00:00:00Z`).getUTCDay() + 7) % 7) * unit;
  const mondayOffset = ((1 - new Date(`${origin}T00:00:00Z`).getUTCDay() + 7) % 7) * unit;
  const grid = `linear-gradient(to right, #f1f0f4 1px, transparent 1px), linear-gradient(to right, #e6e4ec 1px, transparent 1px), linear-gradient(to right, #f7f7fa 0, #f7f7fa ${2 * unit}px, transparent ${2 * unit}px)`;
  const gridStyle = { backgroundImage: grid, backgroundPosition: `0 0, ${mondayOffset}px 0, ${weekendOffset}px 0`, backgroundSize: `${unit}px 100%, ${7 * unit}px 100%, ${7 * unit}px 100%` };
  // Binary search avoids walking every expanded task on each scroll.
  const lowerBound = (value: number) => { let lo = 0; let hi = positions.length; while (lo < hi) { const mid = (lo + hi) >>> 1; if (positions[mid]! < value) lo = mid + 1; else hi = mid; } return lo; };
  const first = Math.max(0, lowerBound(viewport.top - 240) - 1);
  const last = Math.min(rows.length, lowerBound(viewport.top + viewport.height + 240));
  // A short bar's label must not leak out from behind the sticky name column
  // after the bar itself has scrolled out of view.
  useEffect(() => {
    const root = scroll.current;
    if (!root) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const label = entry.target.nextElementSibling;
        if (label instanceof HTMLElement && label.hasAttribute('data-short-label')) label.style.visibility = entry.isIntersecting ? 'visible' : 'hidden';
      }
    }, { root, rootMargin: `0px 0px 0px -${nameWidth}px` });
    root.querySelectorAll('[data-short-bar]').forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [first, last, nameWidth, query.data, overrides, scale]);
  const row = useMemo(() => {
    const cache = new Map<string, ReactNode>();
    const renderRow = (item: Item, task = false) => {
      const coverage = isReq(item) ? coverageMap.get(item.id) : null; const span = interval(item); const left = span ? x(span.start) : 0; const barWidth = span ? ganttBarWidth(span.start, span.end, unit) : 0;
      const title = span ? `${item.title}\n${label(item)}\n开始：${span.start}\n${span.undated ? `已进行 ${span.elapsedDays} 天，未设置预期结束` : `预期结束：${item.dueDate ?? '未设置'}`}${span.overdueDays ? `\n已逾期 ${span.overdueDays} 天` : ''}\n实际开始：${item.actualStartAt ? localDate(item.actualStartAt, timezone) : '—'}\n实际完成：${item.actualDoneAt ? localDate(item.actualDoneAt, timezone) : '—'}${span.closed && !item.actualDoneAt && item.closedAt ? `\n关闭时间（回退）：${localDate(item.closedAt, timezone)}` : ''}${isReq(item) ? `\n任务：${item.taskCounts.done}/${item.taskCounts.total}` : ''}\n${item.members.map(m => `${m.user.name} · ${m.role || m.duty}`).join('、')}` : '';
      const color = item.status === 'done' ? 'bg-success' : closed(item) ? 'bg-slate-300' : span?.active ? 'bg-primary-600' : 'bg-primary-200 border border-primary-400';
      return <div key={`${task ? 't' : 'r'}${item.id}`} className="group/row flex h-10 border-b border-line"><div className={`sticky left-0 z-10 flex shrink-0 items-center gap-1 border-r border-line bg-white px-2 text-xs ${task ? 'pl-7 before:absolute before:bottom-0 before:left-5 before:top-0 before:w-px before:bg-line' : ''}`} style={{ width: nameWidth }} >{isReq(item) ? <button aria-label={isExpanded(item) ? '收起任务' : '展开任务'} aria-expanded={isExpanded(item)} className="w-5 text-ink-3" onClick={() => setOverrides(prev => ({ ...prev, [item.id]: !isExpanded(item) }))}>{isExpanded(item) ? '▾' : '▸'}</button> : <span className="w-5"/>}<Link className="min-w-0 flex-1 truncate hover:text-primary-600" to={link(item)}>{item.title}</Link><People item={item} ownersOnly/>{isReq(item) && !closed(item) && <span className="opacity-0 group-hover/row:opacity-100 focus-within:opacity-100"><FinishMenu onFinish={() => finishControl.finish([item.id], item.taskCounts.open)}/></span>}{!span && <span className="shrink-0 text-ink-3">未排期</span>}<span className="flex shrink-0 items-center gap-1 text-ink-3"><StatusDot status={item.status}/>{label(item)}</span>{isReq(item) && span?.undated && <UndatedBadge id={item.id}/>}</div><div data-pan className="relative shrink-0 cursor-grab active:cursor-grabbing" style={{ width, ...gridStyle }}><span className="pointer-events-none absolute inset-y-0 bg-primary-100/50" style={{ left: x(today()), width: unit }}/><span className="pointer-events-none absolute inset-y-0 z-[1] w-px bg-primary-600" style={{ left: x(today()) + unit / 2 }}/>{coverage && <div title="任务覆盖范围" className="absolute top-8 h-1 rounded bg-primary-600/30" style={{ left: x(coverage.start), width: ganttBarWidth(coverage.start, coverage.end, unit) }}/>} {span && <><div data-no-pan data-short-bar={barWidth < 100 ? '' : undefined} onMouseEnter={e => setTip({ text: title, x: Math.min(e.clientX, window.innerWidth - 280), y: Math.min(e.clientY + 15, window.innerHeight - 210) })} onMouseLeave={() => setTip(null)} className={`group absolute ${task ? 'top-3.5 h-3' : 'top-2 h-6'} overflow-visible rounded-full ${color} ${span.undated ? 'border border-dashed border-primary-500' : ''}`} style={{ left, width: barWidth, ...(span.undated ? { backgroundImage: 'linear-gradient(to right, transparent 65%, rgba(255,255,255,.75))' } : {}) }}><Link to={link(item)} className="absolute inset-0" aria-label={`打开${item.title}`} />{barWidth >= 100 && !task && <span className="pointer-events-none sticky top-0 block truncate px-3 text-xs leading-6 text-white" style={{ left: nameWidth, width: Math.min(160, barWidth) }}>{item.title}</span>}{span.overdueDays > 0 && item.dueDate && <span className="pointer-events-none absolute inset-y-0 rounded-r-full" style={{ left: x(item.dueDate) + unit - left, right: 0, background: 'repeating-linear-gradient(135deg, #fecaca 0 4px, #ef4444 4px 6px)' }}/>}<span onPointerDown={e => resize(e,item,'start')} className="absolute inset-y-0 left-0 z-[2] w-2 cursor-ew-resize" title="拖动调整计划开始"/><span onPointerDown={e => resize(e,item,'end')} className="absolute inset-y-0 right-0 z-[2] w-2 cursor-ew-resize" title="拖动调整截止日期"/></div>{barWidth < 100 && <span data-short-label className="pointer-events-none absolute top-3 max-w-40 truncate pl-1 text-xs text-ink-2" style={{ left: left + barWidth, visibility: 'hidden' }}>{item.title}{task && span.undated ? ' · 未定结束' : ''}</span>}{task && span.undated && barWidth >= 100 && <span className="pointer-events-none absolute top-3 whitespace-nowrap pl-1 text-[10px] text-ink-3" style={{left:left + barWidth}}>未定结束</span>}{item.dueDate && (!span.closed || item.dueDate < span.end) && <span className={`absolute top-4 z-[2] h-2 w-2 rotate-45 ${span.closed ? 'bg-amber-300' : 'bg-amber-500'}`} style={{ left: x(item.dueDate) + unit - 4 }} title={`预期结束 ${item.dueDate.slice(5).replace('-', '/')}`}/>}</>}</div></div>;
    };
    return (item: Item, task = false) => { const key = `${task ? "t" : "r"}${item.id}`; if (!cache.has(key)) cache.set(key, renderRow(item, task)); return cache.get(key); };
    // The cached handlers use the stable mutation functions; invalidate when row data or display state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, overrides, coverageMap, timezone, scale, localToday, origin, nameWidth]);
  if (query.isLoading) return <Loading />; if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <div className="min-w-0"><div className="flex flex-wrap items-center gap-2 pt-4"><span className="text-xs text-ink-3">视图</span>{!topicId && <FilterSelect label="按 Topic" value={[grouping]} options={[{value:'topic',label:'按 Topic'},{value:'owner',label:'按成员'}]} onChange={v => set('group',v[0] ?? 'topic')}/>}<FilterSelect label="缩放" value={[scale]} options={[{value:'day',label:'日'},{value:'week',label:'周'},{value:'month',label:'月'}]} onChange={v => set('scale',v[0] ?? 'day')}/><span className="mx-1 h-5 w-px bg-line"/><span className="text-xs text-ink-3">操作</span>{[['回到今天',reset],['全部展开',() => setAll(true)],['全部收起',() => setAll(false)]].map(([label, action]) => <button type="button" className={filterButton} key={label as string} onClick={action as () => void}>{label as string}</button>)}<Checkbox checked={showDone} onChange={setShowDone} label="显示已完成"/><span className="ml-auto"><Popover button="ⓘ" buttonTitle="甘特图图例" buttonClassName="cursor-help text-ink-3" align="end">{() => <div className="space-y-2 p-3 text-xs text-ink-2"><p>实色 = 计划 / 进行中</p><p>渐隐 = 未定结束</p><p>红色斜纹 = 逾期</p><p>◆ = 预期结束</p><p>拖动画布平移，拖动条形两端调整日期</p></div>}</Popover></span></div><Filters params={params} set={set} topicId={topicId} gantt />{finishControl.dialog}
    {tip && createPortal(<div role="tooltip" className="pointer-events-none fixed z-50 w-64 whitespace-pre-line rounded-md border border-line bg-white p-3 text-xs leading-5 text-ink shadow-lg" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>, document.body)}
    <div ref={scroll} onScroll={e => { const top = e.currentTarget.scrollTop; const height = e.currentTarget.clientHeight; const left = e.currentTarget.scrollLeft; const width = e.currentTarget.clientWidth; setViewport(prev => Math.abs(prev.top - top) >= 200 || Math.abs(prev.left - left) >= 160 || prev.height !== height || prev.width !== width ? { top, height, left, width } : prev); }} onPointerDown={e => { if (e.button !== 0 || !(e.target instanceof HTMLElement) || !e.target.closest('[data-pan]') || !!e.target.closest('[data-no-pan]')) return; pan.current = { x: e.clientX, left: e.currentTarget.scrollLeft, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (!pan.current) return; const delta = e.clientX - pan.current.x; if (Math.abs(delta) > 3) pan.current.moved = true; e.currentTarget.scrollLeft = pan.current.left - delta; }} onPointerUp={() => { pan.current = null; }} onPointerCancel={() => { pan.current = null; }} className="max-h-[70vh] overflow-auto rounded-card border border-line"><div className="min-w-max"><div className="sticky top-0 z-20 flex h-16 border-b border-line bg-canvas"><div data-name-header className="sticky left-0 z-30 shrink-0 border-r border-line bg-canvas px-3 py-5 text-xs font-medium" style={{ width: nameWidth }}>名称 / 负责人 / 状态<span role="separator" aria-label="拖动调整名称列宽度" onPointerDown={resizeNames} className="absolute inset-y-0 right-0 w-2 cursor-col-resize" /></div><div data-pan className="relative cursor-grab active:cursor-grabbing" style={{ width, ...gridStyle }}><span className="absolute inset-y-0 bg-primary-100/50" style={{left:x(today()),width:unit}}/>{monthHeaders.map(m => <span key={m.key} className="absolute top-0 h-7 overflow-hidden whitespace-nowrap border-l border-b border-primary-200 px-2 text-xs leading-7 text-ink-2" style={{left:m.left,width:m.width}}><span style={{ position: 'absolute', left: Math.max(8, viewport.left - m.left + 8) }}>{m.text}</span></span>)}{days.filter(({d}) => scale === 'day' || (scale === 'week' && (d.getUTCDay() === 1 || d.toISOString().slice(0, 10) === localToday)) || (scale === 'month' && d.getUTCDate() === 1)).map(({index,d}) => <span key={index} className="absolute top-7 z-10 text-center text-[10px] text-ink-3" style={{left:index*unit,width:scale === 'month' ? unit*6 : unit}}>{scale === 'month' ? `${d.getUTCMonth()+1}月` : <><span className={d.toISOString().slice(0, 10) === localToday ? 'rounded bg-primary-600 px-1 text-white' : ''} title={d.toISOString().slice(0, 10) === localToday ? '今天' : undefined}>{d.getUTCDate()}</span>{scale === 'day' && <small className="block">{['日','一','二','三','四','五','六'][d.getUTCDay()]}</small>}</>}</span>)}<span className="pointer-events-none absolute inset-y-0 w-px bg-primary-600" style={{left:x(today()) + unit/2}}/></div></div><div className="relative bg-white" style={{ height: totalHeight }}>{rows.slice(first, last).map((entry, offset) => { const top = positions[first + offset]!; return <div key={entry.kind === 'group' ? `g${entry.name}` : `${entry.task ? 't' : 'r'}${entry.item.id}`} className="absolute left-0" style={{ top, width: width + nameWidth }}>{entry.kind === 'group' ? <div className="sticky left-0 flex h-9 items-center bg-canvas px-3 text-sm font-medium"><button className="sticky left-3" onClick={() => toggleGroup(entry.name)}>{collapsed.has(entry.name) ? '▸' : '▾'} {entry.name} <span className="text-xs font-normal text-ink-3">{entry.count}</span></button></div> : row(entry.item, entry.task)}</div>; })}</div>{!groups.size && <div className="sticky left-0 w-[360px]"><EmptyState compact icon="search" title="没有符合筛选条件的需求" /></div>}</div></div>
  </div>;
}

export function BoardPage() { return <div className="px-5 py-6"><h1 className="text-xl font-semibold">看板</h1><p className="mt-1 text-sm text-ink-3">查看事项进展与风险</p><Board /></div>; }
export function GanttPage() { return <div className="px-5 py-6"><h1 className="text-xl font-semibold">甘特图</h1><p className="mt-1 text-sm text-ink-3">在时间线上查看排期与实际进展</p><Gantt /></div>; }
