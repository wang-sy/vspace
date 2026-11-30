// Topic 进展是默认视图；成员视图仅在主动切换后请求。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { PersonWork, TopicOverview, OverviewProgress, RequirementSummary } from '@vspace/core/contracts';
import { REQUIREMENT_STATUS_LABELS, REQUIREMENT_STATUSES, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { ActivityFeed } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import { BlockedList } from '../components/rows.tsx';
import { Avatar, EmptyState, ErrorState, Loading, PriorityMark, Section, StatusDot, Tabs } from '../components/ui.tsx';

const active = (r: RequirementSummary) => ['in_progress', 'reviewing', 'ready', 'rolling_out'].includes(r.status);
function Requirements({ items, empty }: { items: RequirementSummary[]; empty: string }) {
  if (!items.length) return <p className="text-sm text-ink-3">{empty}</p>;
  return <ul className="divide-y divide-line rounded-lg border border-line bg-white">{items.map(r => <li key={r.id}><Link to={`/requirements/${r.id}`} className="block px-3 py-2 text-sm hover:bg-canvas"><span className="flex items-start gap-2"><StatusDot status={r.status}/><PriorityMark priority={r.priority}/><span className="min-w-0 flex-1 break-words">{r.title}</span></span><span className="mt-1 block pl-4 text-xs text-ink-3">{REQUIREMENT_STATUS_LABELS[r.status]} · 任务 {r.taskCounts.done}/{r.taskCounts.total}{r.dueDate ? ` · ${r.dueDate}` : ''}</span></Link></li>)}</ul>;
}
function Summary({ progress }: { progress: OverviewProgress }) {
  const percentage = progress.total ? Math.round(progress.done * 100 / progress.total) : 0;
  return <div><div className="flex justify-between text-sm"><span>整体完成度 {percentage}%</span><span className="text-ink-3">{progress.done}/{progress.total} 个需求</span></div><div className="my-2 h-2 rounded bg-line-2"><div className="h-2 rounded bg-accent-600" style={{ width: `${percentage}%` }}/></div><div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-3">{REQUIREMENT_STATUSES.map(status => { const count = progress.requirements.filter(r => r.status === status).length; return count ? <span key={status}>{REQUIREMENT_STATUS_LABELS[status]} {count}</span> : null; })}</div><p className="mt-2 text-xs text-ink-3">近 7 天完成 / 上线 {progress.completedRecently.length} · 新开始 {progress.startedRecently.length}</p></div>;
}
export function TeamOverview({ topicId }: { topicId?: string }) {
  const [view, setView] = useState<'items' | 'member'>('items');
  const q = useQuery({ queryKey: ['overview', topicId ?? 'all', view], queryFn: () => api.get<TopicOverview>('/api/overview', { topicId, groupBy: view === 'member' ? 'member' : undefined }) });
  return <div><Tabs value={view} onChange={setView} tabs={[{ value: 'items', label: '按事项' }, { value: 'member', label: '按成员' }]}/>{q.isLoading ? <Loading/> : q.isError || !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()}/> : view === 'member' ? <Section title="按成员">{q.data.people?.length ? <div className="divide-y divide-line rounded-lg border border-line bg-white">{q.data.people.map(p => <Person key={p.user.id} p={p}/>)}</div> : <EmptyState compact title="暂无进行中的事项"/>}</Section> : <ProgressOverview overview={q.data} topicId={topicId}/>}</div>;
}
function ProgressOverview({ overview: o, topicId }: { overview: TopicOverview; topicId?: string }) {
  return <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-[minmax(0,1fr)_300px]"><div className="min-w-0">
    {topicId ? <Section title="进展摘要"><Summary progress={o}/></Section> : <Section title="Topic 进展">{o.topics.length ? <div className="grid gap-3 md:grid-cols-2">{o.topics.map(t => <div key={t.topic?.id ?? 'none'} className="rounded-lg border border-line bg-white p-4"><Link className="font-medium hover:text-accent-600" to={t.topic ? `/topics/${t.topic.id}` : '/unclassified'}>{t.topic?.name ?? '未归类'}</Link><div className="mt-3"><Summary progress={t}/></div><p className="mt-3 text-xs text-ink-2">重点：{t.requirements.filter(active).slice(0, 2).map(r => r.title).join('、') || '暂无'} </p><p className="mt-1 text-xs text-ink-3">临近上线 {o.upcoming.filter(r => r.topic?.id === t.topic?.id).length} · 逾期 {t.overdue.length} · 阻塞 {o.blocked.filter(r => r.topic?.id === t.topic?.id).length}</p></div>)}</div> : <EmptyState compact title="暂无需求"/>}</Section>}
    <Section title="进行中的重点需求"><Requirements items={o.requirements.filter(active).slice(0, 8)} empty="暂无进行中的需求"/></Section>
    <Section title="近 7 天完成 / 上线"><Requirements items={o.completedRecently} empty="近 7 天暂无完成的需求"/></Section>
    <Section title="近 7 天新开始"><Requirements items={o.startedRecently} empty="近 7 天暂无新开始的需求"/></Section>
    <Section title="最近进展"><ActivityFeed items={o.recentProgress} empty="最近没有状态变化"/></Section>
  </div><div className="min-w-0"><Section title="临近上线（未来 14 天）"><Requirements items={o.upcoming} empty="近期没有计划上线的需求"/></Section><Section title="已逾期"><Requirements items={o.overdue} empty="暂无逾期需求"/></Section><Section title="阻塞中">{o.blocked.length ? <BlockedList items={o.blocked}/> : <p className="text-sm text-ink-3">暂无阻塞事项</p>}</Section></div></div>;
}

function Person({ p }: { p: PersonWork }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-canvas">
        <Avatar user={p.user} size={24} />
        <span className="w-20 shrink-0 truncate text-sm font-medium">{p.user.name}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
          {p.tasks[0]?.title ?? p.requirements[0]?.title ?? ''}
        </span>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} className="shrink-0 text-ink-3" />
      </button>
      {open && (
        <ul className="space-y-0.5 px-3 pb-3 pl-12">
          {p.requirements.map((r) => (
            <li key={r.id}>
              <Link to={`/requirements/${r.id}`} className="flex items-center gap-2 rounded px-1.5 py-1 text-[13px] hover:bg-line-2">
                <span className="w-8 shrink-0 text-[12px] text-ink-3">需求</span>
                <PriorityMark priority={r.priority} />
                <span className="min-w-0 flex-1 truncate">{r.title}</span>
                <span className="shrink-0 text-[12px] text-ink-3">{REQUIREMENT_STATUS_LABELS[r.status]}</span>
              </Link>
            </li>
          ))}
          {p.tasks.map((t) => (
            <li key={t.id}>
              <Link to={`/tasks/${t.id}`} className="flex items-center gap-2 rounded px-1.5 py-1 text-[13px] hover:bg-line-2">
                <span className="w-8 shrink-0 text-[12px] text-ink-3">任务</span>
                <PriorityMark priority={t.priority} />
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
                <span className="shrink-0 text-[12px] text-ink-3">{TASK_STATUS_LABELS[t.status]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
