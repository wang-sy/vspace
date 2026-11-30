// Topic 进展是默认视图；成员视图仅在主动切换后请求。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { PersonWork, TopicOverview, RequirementSummary, TaskSummary } from '@vspace/core/contracts';
import { REQUIREMENT_STATUS_LABELS, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { followerGroups, followers, isActiveRequirement, isPendingRequirement, overviewSort } from './progress-logic.ts';
import { useAction, useMe } from '../lib/hooks.ts';
import { UndatedBadge } from '../components/UndatedBadge.tsx';
import { useFinishRequirements } from '../components/FinishRequirement.tsx';
import { ActivityFeed } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import { BlockedList } from '../components/rows.tsx';
import { Avatar, EmptyState, ErrorState, Loading, PriorityMark, Section, StatusDot, Tabs } from '../components/ui.tsx';

function Requirements({ items, empty, tasks, today, showUndated = false }: { items: RequirementSummary[]; empty: string; tasks: TaskSummary[]; today: string; showUndated?: boolean }) {
  if (!items.length) return <p className="text-sm text-ink-3">{empty}</p>;
  return <ul className="divide-y divide-line rounded-card border border-line bg-white shadow-card">{items.map(r => { const members = followers(r, tasks); return <li key={r.id} className="relative"><Link to={`/requirements/${r.id}`} className="block px-4 py-3 text-sm hover:bg-canvas"><span className="flex min-w-0 items-center gap-2"><StatusDot status={r.status}/><PriorityMark priority={r.priority}/><span className="min-w-0 flex-1 truncate">{r.title}</span></span><span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-4 text-xs text-ink-3"><span>{REQUIREMENT_STATUS_LABELS[r.status]} · 任务 {r.taskCounts.done}/{r.taskCounts.total}{r.dueDate && <> · <span className={r.dueDate < today && !['done', 'cancelled'].includes(r.status) ? 'text-red-600' : ''}>{r.dueDate}</span></>}</span><span className="flex min-w-0 flex-wrap items-center gap-2">{members.slice(0, 5).map(m => <span key={m.user.id} className="flex max-w-28 items-center gap-1"><Avatar user={m.user} size={18}/><span className="truncate">{m.user.name}</span><span className="shrink-0">{m.duty === 'owner' && r.members.some(o => o.duty === 'owner' && o.user.id === m.user.id) ? '负责' : m.role || '执行'}</span></span>)}{members.length > 5 && <span title={members.map(m => `${m.user.name} ${m.role || ''}`).join('、')}>+{members.length - 5}</span>}</span></span></Link>{showUndated && !r.dueDate && <span className="absolute right-4 top-3"><UndatedBadge id={r.id}/></span>}</li>; })}</ul>;
}
export function TeamOverview({ topicId }: { topicId?: string }) {
  const [view, setView] = useState<'items' | 'member'>('items');
  const q = useQuery({ queryKey: ['overview', topicId ?? 'all', view], queryFn: () => api.get<TopicOverview>('/api/overview', { topicId, groupBy: view === 'member' ? 'member' : undefined }) });
  return <div><Tabs value={view} onChange={setView} tabs={[{ value: 'items', label: '按事项' }, { value: 'member', label: '按成员' }]}/>{q.isLoading ? <Loading/> : q.isError || !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()}/> : view === 'member' ? <Section title="按成员">{q.data.people?.length ? <div className="divide-y divide-line rounded-card border border-line bg-white shadow-card">{q.data.people.map(p => <Person key={p.user.id} p={p}/>)}</div> : <EmptyState compact title="暂无进行中的事项"/>}</Section> : <ProgressOverview overview={q.data} topicId={topicId}/>}</div>;
}
function ProgressOverview({ overview: o, topicId }: { overview: TopicOverview; topicId?: string }) {
  const timezone = useMe().data?.timezone || 'Asia/Shanghai';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const active = o.requirements.filter(isActiveRequirement).sort(overviewSort);
  const pending = o.requirements.filter(isPendingRequirement).sort(overviewSort);
  const groups = followerGroups(active, o.followUpTasks);
  const list = (items: RequirementSummary[], empty: string, showUndated = false) => <Requirements items={items} empty={empty} tasks={o.followUpTasks} today={today} showUndated={showUndated}/>;
  return <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-[minmax(0,1fr)_300px]"><div className="min-w-0">
    <Section title="跟进成员"><div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-ink-2">{[...groups].map(([role, members]) => <span key={role} className="flex flex-wrap items-center gap-1"><span className="rounded-full bg-primary-50 px-2 py-0.5 text-primary-700">{role}</span>{members.map(m => <span key={m.user.id} className="flex items-center gap-1"><Avatar user={m.user} size={20}/>{m.user.name}</span>)}</span>)}{!groups.size && '暂无跟进成员'}</div></Section>
    <Section title="进行中的需求">{list(active, '暂无进行中的需求', true)}<details className="mt-4"><summary className="cursor-pointer text-sm font-medium">待开始</summary><div className="mt-2">{list(pending, '暂无待开始的需求')}</div></details></Section>
    <Section title="近 7 天完成 / 上线">{list(o.completedRecently, '近 7 天暂无完成的需求')}</Section>
    <Section title="最近进展"><ActivityFeed items={o.recentProgress} empty="最近没有状态变化"/></Section>
  </div><div className="min-w-0">{topicId && <CleanupCandidates topicId={topicId}/>}<Section title="临近上线（未来 14 天）">{list(o.upcoming, '近期没有计划上线的需求')}</Section><Section title="已逾期">{list(o.overdue, '暂无逾期需求')}</Section><Section title="阻塞中">{o.blocked.length ? <BlockedList items={o.blocked}/> : <p className="text-sm text-ink-3">暂无阻塞事项</p>}</Section></div></div>;
}

function CleanupCandidates({ topicId }: { topicId: string }) {
  const [all, setAll] = useState(false);
  const q = useQuery({ queryKey: ['cleanup-candidates', topicId], queryFn: () => api.get<{ requirement: RequirementSummary; reasons: string[] }[]>('/api/cleanup-candidates', { topicId }) });
  const active = useAction((id: string) => api.post(`/api/requirements/${id}/confirm-active`, {}));
  const finish = useFinishRequirements();
  return <Section title="待收尾">{q.isError ? <button onClick={() => void q.refetch()}>加载失败，重试</button> : <div className="mt-2 space-y-3">{(all ? q.data : q.data?.slice(0, 5))?.map(({ requirement: r, reasons }) => <div key={r.id} className="rounded-control border border-line bg-white p-4 text-sm shadow-card"><Link to={`/requirements/${r.id}`} className="font-medium">{r.title}</Link><p className="text-xs text-ink-3">{reasons.join('；')}</p><div className="mt-3 flex gap-2 text-xs"><button className="rounded-lg bg-primary-600 px-3 py-1.5 font-medium text-white hover:bg-primary-700" onClick={() => finish.finish([r.id], r.taskCounts.open)}>完成</button><button className="rounded-lg border border-line px-3 py-1.5 text-ink-2 hover:bg-canvas" onClick={() => active.mutate(r.id)}>仍在进行</button></div></div>)}{q.data && q.data.length > 5 && <button onClick={() => setAll(!all)} className="text-xs text-primary-600">{all ? '收起' : '查看全部'}</button>}{q.data?.length === 0 && <p className="text-xs text-ink-3">暂无待收尾事项</p>}</div>}{finish.dialog}</Section>;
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
