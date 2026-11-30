import { useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { REQUIREMENT_STATUSES, REQUIREMENT_STATUS_LABELS, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import type { RequirementDetail, RequirementSummary, TaskSummary } from '@vspace/core/contracts';
import { cardTasks, isActiveRequirement, isRecentlyClosed, isRecentlyClosedGantt, scheduleSort, taskCoverage } from './progress-logic.ts';
import { api, errorMessage } from '../lib/api.ts';
import { useAction, useMe, useTopics, useUsers } from '../lib/hooks.ts';
import { Avatar, Button, ErrorState, Loading } from '../components/ui.tsx';
import { useFinishRequirements } from '../components/FinishRequirement.tsx';

type Dates = { actualStartAt: string | null; actualDoneAt: string | null };
type Req = RequirementSummary & Dates;
type Task = TaskSummary & Dates;
type Item = Req | Task;
type Data = { requirements: Req[]; tasks: Task[] };
const day = 86400000;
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

function Filters({ params, set, topicId, gantt = false }: { params: URLSearchParams; set: (k: string, v: string) => void; topicId?: string; gantt?: boolean }) {
  const topics = useTopics(); const users = useUsers();
  const roles = useQuery({ queryKey: ['member-roles'], queryFn: () => api.get<string[]>('/api/member-roles') });
  return <div className="my-4 flex flex-wrap items-center gap-2">
    <input className={inputClass} placeholder="搜索标题" value={params.get('q') ?? ''} onChange={e => set('q', e.target.value)} />
    {!topicId && <details className="relative"><summary className={`${inputClass} flex cursor-pointer items-center`}>Topic {params.get('topics')?.split(',').length || ''}</summary><div className="absolute z-20 mt-1 max-h-60 w-48 overflow-auto rounded-md border border-line bg-white p-2 shadow-lg">{topics.data?.map(t => <label key={t.id} className="flex gap-2 p-1 text-sm"><input type="checkbox" checked={(params.get('topics')?.split(',') ?? []).includes(t.id)} onChange={e => { const a = (params.get('topics')?.split(',') ?? []).filter(Boolean).filter(x => x !== t.id); if (e.target.checked) a.push(t.id); set('topics', a.join(',')); }} />{t.name}</label>)}</div></details>}
    <select className={inputClass} value={params.get('person') ?? ''} onChange={e => set('person', e.target.value)}><option value="">所有成员</option>{users.data?.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
    <select className={inputClass} value={params.get('role') ?? ''} onChange={e => set('role', e.target.value)}><option value="">所有角色</option>{roles.data?.map(r => <option key={r}>{r}</option>)}</select>
    <select className={inputClass} value={params.get('priority') ?? ''} onChange={e => set('priority', e.target.value)}><option value="">所有优先级</option>{['P0','P1','P2','P3'].map(p => <option key={p}>{p}</option>)}</select>
    <select className={inputClass} value={params.get('type') ?? ''} onChange={e => set('type', e.target.value)}><option value="">所有类型</option><option value="product">产品需求</option><option value="tech">技术需求</option><option value="task">任务</option><option value="bug">Bug</option></select>
    {gantt && <select className={inputClass} value={params.get('status') ?? ''} onChange={e => set('status', e.target.value)}><option value="">所有状态</option>{REQUIREMENT_STATUSES.map(s => <option key={s} value={s}>{REQUIREMENT_STATUS_LABELS[s]}</option>)}</select>}
    {([['mine','与我相关'], ['overdue','已逾期'], ['blocked','阻塞中'], ...(gantt ? [['unfinished','未完成']] : [])] as [string, string][]).map(([key, text]) => <label key={key} className="flex items-center gap-1 text-[13px] text-ink-2"><input type="checkbox" checked={params.get(key) === '1'} onChange={e => set(key, e.target.checked ? '1' : '')} />{text}</label>)}
  </div>;
}

function People({ item }: { item: Pick<Item, 'members'> }) { return <span className="flex -space-x-1">{item.members.filter(m => m.duty === 'owner').map(m => <span key={`${m.user.id}-${m.duty}`} title={`${m.user.name} · ${m.role || '负责人'}`}><Avatar user={m.user} size={22} /></span>)}</span>; }
function Card({ item, timezone, finish }: { item: Item; timezone: string; finish: (ids: string[], open: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const details = useQuery({ queryKey: ['requirement', item.id], queryFn: () => api.get<RequirementDetail>(`/api/requirements/${item.id}`), enabled: expanded });
  const update = useAction(({ id, status }: { id: string; status: string }) => api.patch(`/api/tasks/${id}`, { status }));
  const tasks = details.data?.tasks ?? [];
  const { open, finished } = cardTasks(tasks, closed(item));
  return <div draggable onDragStart={e => { e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, kind: 'requirements' })); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('opacity-50'); }} onDragEnd={e => e.currentTarget.classList.remove('opacity-50')} className="rounded-control border border-line bg-white p-4 shadow-card transition-colors hover:border-primary-200">
    <Link to={link(item)} className="block text-sm font-medium text-ink">{item.title}</Link>
    <div className="mt-2 text-xs text-ink-3">{item.topic?.name ?? '未归类'} · {item.priority} {item.blocked && <span className="text-red-600">· 阻塞</span>}</div>
    <div className="mt-3 flex items-center justify-between"><People item={item} /><span className={`text-xs ${item.dueDate && item.dueDate < localDate(new Date(), timezone) && !closed(item) ? 'text-red-600' : 'text-ink-3'}`}>{item.dueDate ?? '未设置截止'}</span></div>
    {isReq(item) && !closed(item) && <button className="mt-2 text-xs text-primary-600" onClick={() => finish([item.id], item.taskCounts.open)}>完成</button>}
    {isReq(item) && <div className="mt-2 border-t border-line-2 pt-2" onDragStart={e => e.stopPropagation()}>
      <button type="button" aria-expanded={expanded} className="text-xs text-ink-3" onClick={() => setExpanded(!expanded)}>{expanded ? '▾' : '▸'} 任务 {item.taskCounts.done}/{item.taskCounts.total}</button>
      {expanded && <div className="mt-2 space-y-2">{details.isLoading && <span className="text-xs text-ink-3">加载中</span>}{details.isError && <button type="button" onClick={() => void details.refetch()}>加载失败，重试</button>}{open.map(t => <div key={t.id} className="flex items-center gap-1 text-xs"><Link className="min-w-0 flex-1 truncate" to={`/tasks/${t.id}`}>{t.title}</Link><People item={t} /><select aria-label={`修改任务 ${t.title} 状态`} value={t.status} className="max-w-20 rounded border border-line" onChange={e => update.mutate({ id: t.id, status: e.target.value })}>{Object.entries(TASK_STATUS_LABELS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></div>)}{finished.length > 0 && <><button type="button" className="text-xs text-ink-3" onClick={() => setShowClosed(!showClosed)}>{showClosed ? '▾' : '▸'} 已完成 {finished.length} 项</button>{showClosed && finished.map(t => <Link key={t.id} className="block text-xs text-ink-3" to={`/tasks/${t.id}`}>{t.title}</Link>)}</>}</div>}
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
  for (const item of items) { const keys = group === 'topic' ? [item.topic?.name ?? '未归类'] : group === 'owner' ? item.members.filter(m => m.duty === 'owner').map(m => m.user.name) : group === 'role' ? item.members.map(m => m.role).filter((r): r is string => !!r) : ['全部']; for (const key of new Set(keys.length ? keys : ['未指定'])) groups.set(key, [...(groups.get(key) ?? []), item]); }
  if (!groups.size) groups.set('全部', []);
  return <div className="min-w-0"><div className="flex flex-wrap items-center gap-2 pt-4"><select aria-label="泳道" className={inputClass} value={group} onChange={e => set('group', e.target.value)}><option value="">不分泳道</option><option value="topic">按 Topic</option></select></div>
    <Filters params={params} set={set} topicId={topicId}/>{finishControl.dialog}
    <div className="overflow-x-auto pb-4">{[...groups].map(([name, groupItems]) => <section key={name} className="mb-5">{group && <h3 className="mb-2 text-sm font-semibold">{name}</h3>}<div className="flex min-w-max gap-3">{statuses.map(status => { const all = groupItems.filter(i => i.status === status); const shown = ['done', 'cancelled'].includes(status) && !showDone ? all.filter(i => isRecentlyClosed(isReq(i) ? i.closedAt : i.actualDoneAt)) : all; return <div key={status} onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('ring-2', 'ring-primary-400', 'bg-primary-50'); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove('ring-2', 'ring-primary-400', 'bg-primary-50'); }} onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('ring-2', 'ring-primary-400', 'bg-primary-50'); try { const payload = JSON.parse(e.dataTransfer.getData('text/plain')) as { id: string; kind: string }; if (payload.kind === mode) { if (status === 'done') { const req = query.data.requirements.find(r => r.id === payload.id); if (req) finishControl.finish([req.id], req.taskCounts.open); return; } const reason = ['paused', 'cancelled'].includes(status) ? window.prompt(`请输入${labels[status]}原因`) : undefined; if (reason === null) return; if (reason !== undefined && !reason.trim()) { window.alert('请填写变更原因'); return; } update.mutate({ ...payload, status, reason }); } } catch { /* 非看板拖拽 */ } }} className="w-[280px] rounded-card bg-canvas p-3"><button type="button" onClick={() => set('status', params.get('status') === status ? '' : status)} className="mb-3 flex w-full items-center justify-between px-1 text-sm font-medium text-ink-2"><span>{labels[status]}</span></button><div className="space-y-2">{shown.map(i => <Card key={i.id} item={i} timezone={timezone} finish={finishControl.finish} />)}</div>{['done', 'cancelled'].includes(status) && all.length > shown.length && <button className="mt-2 text-xs text-primary-600" onClick={() => setShowDone(true)}>显示全部</button>}{['done', 'cancelled'].includes(status) && showDone && <button className="mt-2 text-xs text-primary-600" onClick={() => setShowDone(false)}>只显示最近 7 天</button>}</div>; })}</div></section>)}</div>{items.length === 0 && <p className="py-8 text-center text-sm text-ink-3">没有符合条件的事项</p>}</div>;
}

export function Gantt({ topicId }: { topicId?: string }) {
  const finishControl = useFinishRequirements();
  const { params, set, query } = useAggregate(topicId); const storageKey = `vspace-gantt-expanded-${topicId ?? 'global'}`; const [overrides, setOverrides] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(storageKey) || '{}') as Record<string, boolean>; } catch { return {}; } }); const [showDone, setShowDone] = useState(false); const [collapsed, setCollapsed] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(`${storageKey}-groups`) || '[]') as string[]); } catch { return new Set(); } }); const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null); const scroll = useRef<HTMLDivElement>(null); const [viewport, setViewport] = useState({ top: 0, height: 700 }); const pan = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const timezone = useMe().data?.timezone || 'Asia/Shanghai';
  const localToday = localDate(new Date(), timezone);
  const today = () => localToday;
  const late = (i: Item) => !!i.dueDate && i.dueDate < today() && !closed(i);
  const startOf = (i: Item) => (isReq(i) ? i.plannedStartDate : i.plannedStartDate || (i.actualStartAt ? localDate(i.actualStartAt, timezone) : null)) || i.dueDate || today();
  const endOf = (i: Item) => i.dueDate || startOf(i);
  const update = useAction(({ kind, id, patch }: { kind: string; id: string; patch: Record<string, string> }) => api.patch(`/api/${kind}/${id}`, patch));
  const scale = params.get('scale') ?? 'week'; const unit = scale === 'week' ? 13 : scale === 'month' ? 7 : 3;
  const origin = useMemo(() => { const d = new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - 365); return d; }, []);
  const rangeDays = 730; const width = rangeDays * unit; const x = (s: string) => Math.round((new Date(`${s.slice(0,10)}T00:00:00`).getTime() - origin.getTime()) / day) * unit;
  const reset = () => { if (scroll.current) scroll.current.scrollLeft = Math.max(0, 365 * unit - 200); };
  useEffect(() => { if (scroll.current) scroll.current.scrollLeft = 323 * unit; }, [unit, query.isLoading]);
  const toggleGroup = (key: string) => setCollapsed(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  useEffect(() => { localStorage.setItem(storageKey, JSON.stringify(overrides)); }, [storageKey, overrides]);
  useEffect(() => { localStorage.setItem(`${storageKey}-groups`, JSON.stringify([...collapsed])); }, [storageKey, collapsed]);
  const isExpanded = (req: Req) => overrides[req.id] ?? isActiveRequirement(req);
  const setAll = (value: boolean) => { setOverrides(Object.fromEntries((query.data?.requirements ?? []).map(r => [r.id, value]))); if (value) setCollapsed(new Set()); };
  const resize = (e: PointerEvent<HTMLSpanElement>, item: Item, edge: 'start' | 'end') => { e.preventDefault(); e.stopPropagation(); const begin = e.clientX; const initial = edge === 'start' ? startOf(item) : (item.dueDate ?? endOf(item)); const onUp = (ev: globalThis.PointerEvent) => { window.removeEventListener('pointerup', onUp); const delta = Math.round((ev.clientX - begin) / unit); if (!delta) return; const d = new Date(`${initial}T12:00:00`); d.setDate(d.getDate() + delta); update.mutate({ kind: isReq(item) ? 'requirements' : 'tasks', id: item.id, patch: { [edge === 'start' ? 'plannedStartDate' : 'dueDate']: date(d) } }); }; window.addEventListener('pointerup', onUp, { once: true }); };
  const grouping = topicId ? 'topic' : params.get('group') ?? 'topic';
  const groups = useMemo(() => { const result = new Map<string, Req[]>(); for (const req of query.data?.requirements ?? []) { if (closed(req) && !showDone && !isRecentlyClosedGantt(req.closedAt)) continue; const keys = topicId ? [''] : grouping === 'owner' ? req.members.filter(m => m.duty === 'owner').map(m => m.user.name) : [req.topic?.name ?? '未归类']; for (const key of new Set(keys.length ? keys : ['未指定'])) { const list = result.get(key) ?? []; list.push(req); result.set(key, list); } } for (const list of result.values()) list.sort((a,b) => Number(closed(a)) - Number(closed(b)) || scheduleSort({ ...a, actualStartAt: null }, { ...b, actualStartAt: null }) || a.priority.localeCompare(b.priority)); return result; }, [query.data, grouping, topicId, showDone]);
  const taskMap = useMemo(() => { const result = new Map<string, Task[]>(); for (const t of query.data?.tasks ?? []) if (t.requirement) { const list = result.get(t.requirement.id) ?? []; list.push(t); result.set(t.requirement.id, list); } for (const list of result.values()) list.sort((a, b) => scheduleSort({ ...a, actualStartAt: a.actualStartAt ? localDate(a.actualStartAt, timezone) : null }, { ...b, actualStartAt: b.actualStartAt ? localDate(b.actualStartAt, timezone) : null })); return result; }, [query.data, timezone]);
  const coverageMap = useMemo(() => new Map([...taskMap].map(([id, tasks]) => [id, taskCoverage(tasks.map(t => ({ ...t, actualStartAt: t.actualStartAt ? localDate(t.actualStartAt, timezone) : null })))])), [taskMap, timezone]);
  const layout = useMemo(() => { const rows: ({ kind: 'group'; name: string; count: number } | { kind: 'item'; item: Item; task: boolean })[] = [];
    for (const [name, requirements] of [...groups.entries()].sort(([a],[b]) => a.localeCompare(b))) {
      if (!topicId) rows.push({ kind: 'group', name, count: requirements.length });
      if (!collapsed.has(name) || topicId) for (const req of requirements) { rows.push({ kind: 'item', item: req, task: false }); if (overrides[req.id] ?? isActiveRequirement(req)) for (const task of taskMap.get(req.id) ?? []) if (!closed(req) || closed(task)) rows.push({ kind: 'item', item: task, task: true }); }
    }
    const positions: number[] = []; let totalHeight = 0; for (const entry of rows) { positions.push(totalHeight); totalHeight += entry.kind === 'group' ? 36 : 40; } return { rows, positions, totalHeight };
  }, [groups, taskMap, collapsed, overrides, topicId]);
  const { rows, positions, totalHeight } = layout;
  const ticks: { offset: number; text: string }[] = []; const tick = new Date(origin);
  if (scale === 'week') tick.setDate(tick.getDate() + (8 - tick.getDay()) % 7);
  else { tick.setDate(1); if (scale === 'quarter') tick.setMonth(Math.ceil((tick.getMonth() + 1) / 3) * 3); else tick.setMonth(tick.getMonth() + 1); }
  while ((tick.getTime() - origin.getTime()) / day < rangeDays) { ticks.push({ offset: Math.round((tick.getTime() - origin.getTime()) / day) * unit, text: scale === 'quarter' ? `${tick.getFullYear()} Q${Math.floor(tick.getMonth() / 3) + 1}` : scale === 'month' ? `${tick.getFullYear()}-${String(tick.getMonth() + 1).padStart(2, '0')}` : date(tick) }); if (scale === 'week') tick.setDate(tick.getDate() + 7); else tick.setMonth(tick.getMonth() + (scale === 'quarter' ? 3 : 1)); }
  const grid = `repeating-linear-gradient(to right, transparent 0, transparent ${7 * unit - 1}px, #e5e3eb ${7 * unit - 1}px, #e5e3eb ${7 * unit}px)`;
  // Binary search avoids walking every expanded task on each scroll.
  const lowerBound = (value: number) => { let lo = 0; let hi = positions.length; while (lo < hi) { const mid = (lo + hi) >>> 1; if (positions[mid]! < value) lo = mid + 1; else hi = mid; } return lo; };
  const first = Math.max(0, lowerBound(viewport.top - 240) - 1);
  const last = Math.min(rows.length, lowerBound(viewport.top + viewport.height + 240));
  const row = useMemo(() => {
    const cache = new Map<string, ReactNode>();
    const renderRow = (item: Item, task = false) => { const coverage = isReq(item) ? coverageMap.get(item.id) : null; const hasDate = (isReq(item) ? !!item.plannedStartDate : !!(item.plannedStartDate || item.actualStartAt)) || !!item.dueDate; const left = x(startOf(item)); const right = x(endOf(item)); const barWidth = Math.max(unit, right - left + unit); const title = `${item.title}\n${label(item)}\n${item.members.map(m => `${m.user.name} · ${m.role || m.duty}`).join('、')}\n开始：${startOf(item)}\n截止：${item.dueDate ?? '未设置'}\n实际开始：${item.actualStartAt ? localDate(item.actualStartAt, timezone) : '—'}\n实际完成：${item.actualDoneAt ? localDate(item.actualDoneAt, timezone) : '—'}${isReq(item) ? `\n任务：${item.taskCounts.done}/${item.taskCounts.total}` : ''}`;
    return <div key={`${task ? 't' : 'r'}${item.id}`} className="flex h-10 border-b border-line"><div className={`sticky left-0 z-10 flex w-64 shrink-0 items-center gap-1 border-r border-line bg-white px-2 text-xs ${task ? 'pl-7 before:absolute before:bottom-0 before:left-5 before:top-0 before:w-px before:bg-line' : ''}`} >{isReq(item) ? <button aria-label="展开任务" className="w-5 text-ink-3" onClick={() => setOverrides(prev => ({ ...prev, [item.id]: !isExpanded(item) }))}>{isExpanded(item) ? '▾' : '▸'}</button> : <span className="w-5"/>}<Link className="min-w-0 flex-1 truncate hover:text-primary-600" to={link(item)}>{item.title}</Link><People item={item}/>{isReq(item) && !closed(item) && <button className="text-primary-600" onClick={() => finishControl.finish([item.id], item.taskCounts.open)}>完成</button>}{!hasDate && <span className="shrink-0 text-ink-3">未排期</span>}<span className="text-ink-3">{label(item)}</span></div><div data-pan className="relative shrink-0 cursor-grab active:cursor-grabbing" style={{ width }}>{coverage && (coverage.start < (isReq(item) ? item.plannedStartDate ?? coverage.start : coverage.start) || coverage.end > (item.dueDate ?? coverage.end)) && <div title="任务覆盖范围" className="absolute top-8 h-1 rounded bg-primary-600/30" style={{ left: x(coverage.start), width: Math.max(unit, x(coverage.end) - x(coverage.start) + unit) }}/>} {hasDate && <div data-no-pan onMouseEnter={e => setTip({ text: title, x: Math.min(e.clientX, window.innerWidth - 280), y: Math.min(e.clientY + 15, window.innerHeight - 210) })} onMouseLeave={() => setTip(null)} className={`group absolute ${task ? 'top-4 h-2' : 'top-2.5 h-5'} rounded ${item.status === 'done' ? 'bg-success' : closed(item) ? 'bg-slate-300' : item.status === 'in_progress' ? 'bg-primary-600' : item.status === 'todo' ? 'bg-slate-400' : item.status === 'to_review' ? 'bg-warning' : item.status === 'reviewing' ? 'bg-warning' : item.status === 'rolling_out' ? 'bg-[#6d4ac8]' : item.status === 'paused' ? 'bg-warning' : item.status === 'ready' ? 'bg-info' : 'bg-ink-3'} ${!item.dueDate && !closed(item) ? 'border border-dashed border-primary-600 opacity-60' : ''}`} style={{ left, width: barWidth }}><Link to={link(item)} className="absolute inset-0" aria-label={`打开${item.title}`} />{late(item) && <span className="pointer-events-none absolute inset-y-0 right-0 bg-red-400/70" style={{ width: Math.max(0, x(today()) - x(item.dueDate!)) }} />}{<span onPointerDown={e => resize(e,item,'start')} className="absolute inset-y-0 left-0 z-[2] w-2 cursor-ew-resize" title="拖动调整计划开始" />}<span onPointerDown={e => resize(e,item,'end')} className="absolute inset-y-0 right-0 z-[2] w-2 cursor-ew-resize" title="拖动调整截止日期" /></div>}{item.dueDate && <span className="absolute top-4 h-2 w-2 rotate-45 bg-amber-500" style={{ left: x(item.dueDate) }} title={`截止 ${item.dueDate}`} />}</div></div>; };
    return (item: Item, task = false) => { const key = `${task ? "t" : "r"}${item.id}`; if (!cache.has(key)) cache.set(key, renderRow(item, task)); return cache.get(key); };
    // The cached handlers use the stable mutation functions; invalidate when row data or display state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, overrides, coverageMap, timezone, scale, localToday, origin]);
  if (query.isLoading) return <Loading />; if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <div className="min-w-0"><div className="flex flex-wrap items-center gap-2 pt-4">{!topicId && <select aria-label="分组" className={inputClass} value={grouping} onChange={e => set('group',e.target.value)}><option value="topic">按 Topic</option><option value="owner">按成员</option></select>}<select aria-label="缩放" className={inputClass} value={scale} onChange={e => set('scale',e.target.value)}><option value="week">周</option><option value="month">月</option><option value="quarter">季度</option></select><Button onClick={reset}>回到今天</Button><Button onClick={() => setAll(true)}>全部展开</Button><Button onClick={() => setAll(false)}>全部收起</Button><label className="text-xs text-ink-2"><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)}/> 显示已完成</label><span className="text-xs text-ink-3">拖动画布平移，拖动条形两端调整日期</span></div><Filters params={params} set={set} topicId={topicId} gantt />{finishControl.dialog}
    {tip && createPortal(<div role="tooltip" className="pointer-events-none fixed z-50 w-64 whitespace-pre-line rounded-md border border-line bg-white p-3 text-xs leading-5 text-ink shadow-lg" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>, document.body)}
    <div ref={scroll} onScroll={e => { const top = e.currentTarget.scrollTop; const height = e.currentTarget.clientHeight; setViewport(prev => Math.abs(prev.top - top) >= 200 || prev.height !== height ? { top, height } : prev); }} onPointerDown={e => { if (e.button !== 0 || !(e.target instanceof HTMLElement) || !e.target.closest('[data-pan]') || !!e.target.closest('[data-no-pan]')) return; pan.current = { x: e.clientX, left: e.currentTarget.scrollLeft, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (!pan.current) return; const delta = e.clientX - pan.current.x; if (Math.abs(delta) > 3) pan.current.moved = true; e.currentTarget.scrollLeft = pan.current.left - delta; }} onPointerUp={() => { pan.current = null; }} onPointerCancel={() => { pan.current = null; }} className="max-h-[70vh] overflow-auto rounded-card border border-line"><div className="min-w-max"><div className="sticky top-0 z-20 flex h-10 border-b border-line bg-canvas"><div className="sticky left-0 z-30 w-64 shrink-0 border-r border-line bg-canvas px-3 py-3 text-xs font-medium">名称 / 负责人 / 状态</div><div data-pan className="relative cursor-grab active:cursor-grabbing" style={{ width }}>{ticks.map(t => <span key={t.offset} className="pointer-events-none absolute top-3 border-l border-line pl-1 text-xs text-ink-3" style={{ left: t.offset }}>{t.text}</span>)}</div></div><div className="relative bg-white" style={{ height: totalHeight, backgroundImage: grid, backgroundPositionX: 256 }}><div className="pointer-events-none absolute top-0 bottom-0 z-[1] w-0.5 bg-primary-600" style={{ left: 256 + x(today()) }} />{rows.slice(first, last).map((entry, offset) => { const top = positions[first + offset]!; return <div key={entry.kind === 'group' ? `g${entry.name}` : `${entry.task ? 't' : 'r'}${entry.item.id}`} className="absolute left-0" style={{ top, width: width + 256 }}>{entry.kind === 'group' ? <div className="sticky left-0 flex h-9 items-center bg-canvas px-3 text-sm font-medium"><button className="sticky left-3" onClick={() => toggleGroup(entry.name)}>{collapsed.has(entry.name) ? '▸' : '▾'} {entry.name} <span className="text-xs font-normal text-ink-3">{entry.count}</span></button></div> : row(entry.item, entry.task)}</div>; })}</div>{!groups.size && <div className="sticky left-0 p-8 text-sm text-ink-3">没有符合条件的需求</div>}</div></div>
  </div>;
}

export function BoardPage() { return <div className="px-5 py-6"><h1 className="text-xl font-semibold">看板</h1><p className="mt-1 text-sm text-ink-3">查看事项进展与风险</p><Board /></div>; }
export function GanttPage() { return <div className="px-5 py-6"><h1 className="text-xl font-semibold">甘特图</h1><p className="mt-1 text-sm text-ink-3">在时间线上查看排期与实际进展</p><Gantt /></div>; }
