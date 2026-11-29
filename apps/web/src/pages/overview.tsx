// 团队概况：每个人在做什么、阻塞、临近上线、最近决策和进展。Topic 概览和「和我相关 · 团队」共用。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { PersonWork, TopicOverview } from '@vspace/core/contracts';
import { REQUIREMENT_STATUS_LABELS, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { daysUntil, shortDate } from '../lib/time.ts';
import { ActivityFeed, DecisionItem } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import { BlockedList } from '../components/rows.tsx';
import { Avatar, cx, EmptyState, ErrorState, Loading, PriorityMark, Section, StatusDot } from '../components/ui.tsx';

export function TeamOverview({ topicId }: { topicId?: string }) {
  const q = useQuery({
    queryKey: ['overview', topicId ?? 'all'],
    queryFn: () => api.get<TopicOverview>('/api/overview', { topicId }),
  });
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const o = q.data;
  const empty = o.people.length === 0 && o.blocked.length === 0 && o.upcoming.length === 0 && o.recentProgress.length === 0;
  if (empty) return <EmptyState icon="list" title="这里还没有进行中的工作" hint="需求和任务开始推进后，这里会汇总每个人在做什么。" />;

  return (
    <div className="grid grid-cols-1 gap-x-10 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0">
        {o.blocked.length > 0 && (
          <Section title={<span className="text-red-700">阻塞中</span>} count={o.blocked.length}>
            <BlockedList items={o.blocked} />
          </Section>
        )}
        <Section title="每个人在做" count={o.people.length}>
          {o.people.length === 0 ? (
            <div className="text-[13px] text-ink-3">暂无进行中的工作</div>
          ) : (
            <div className="divide-y divide-line rounded-lg border border-line bg-white">
              {o.people.map((p) => (
                <Person key={p.user.id} p={p} />
              ))}
            </div>
          )}
        </Section>
        <Section title="最近进展">
          <ActivityFeed items={o.recentProgress} empty="最近没有状态变化" />
        </Section>
      </div>
      <div className="min-w-0">
        <Section title="临近上线" count={o.upcoming.length}>
          {o.upcoming.length === 0 ? (
            <div className="text-[13px] text-ink-3">近期没有计划上线的需求</div>
          ) : (
            <ul className="space-y-1">
              {o.upcoming.map((r) => {
                const d = r.dueDate ? daysUntil(r.dueDate) : null;
                return (
                  <li key={r.id}>
                    <Link to={`/requirements/${r.id}`} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-line-2">
                      <StatusDot status={r.status} />
                      <span className="min-w-0 flex-1 truncate">{r.title}</span>
                      <span className={cx('shrink-0 text-[12px]', d !== null && d < 0 ? 'text-red-600' : d !== null && d <= 3 ? 'text-amber-700' : 'text-ink-3')}>
                        {d === null ? '' : d < 0 ? `逾期 ${-d} 天` : d === 0 ? '今天' : shortDate(r.dueDate)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
        <Section title="最近决策" count={o.recentDecisions.length}>
          {o.recentDecisions.length === 0 ? (
            <div className="text-[13px] text-ink-3">还没有记录决策。在讨论里把结论标为决策，就会出现在这里。</div>
          ) : (
            <div className="rounded-lg border border-line bg-white">
              {o.recentDecisions.map((c) => (
                <DecisionItem key={c.id} comment={c} />
              ))}
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}

function Person({ p }: { p: PersonWork }) {
  const [open, setOpen] = useState(false);
  const total = p.requirements.length + p.tasks.length;
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-canvas">
        <Avatar user={p.user} size={24} />
        <span className="w-20 shrink-0 truncate text-sm font-medium">{p.user.name}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
          {p.tasks[0]?.title ?? p.requirements[0]?.title ?? ''}
          {total > 1 && <span className="text-ink-3"> 等 {total} 项</span>}
        </span>
        {p.blockedCount > 0 && <span className="shrink-0 rounded bg-red-50 px-1.5 text-[12px] text-red-700">阻塞 {p.blockedCount}</span>}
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
