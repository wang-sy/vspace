import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { REQUIREMENT_STATUS_LABELS, type MemberRef, type RequirementSummary } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { Avatar, ErrorState, Loading } from '../components/ui.tsx';
import { FoldList } from '../components/FoldList.tsx';
import { FOLD_PAGE } from '../components/fold-logic.ts';
import { dutyLabel, MemberAvatars } from '../components/Members.tsx';
import { Popover } from '../components/Picker.tsx';
import { overviewGroups, progressPhrase, shortActivityDate, verifiedActivity } from '../components/activity-logic.ts';

export function ProgressMembers({ members }: { members: MemberRef[] }) {
  const owners = members.filter(m => m.duty === 'owner');
  const others = members.filter(m => m.duty !== 'owner');
  const byUser = new Map<string, MemberRef>();
  for (const member of [...owners, ...others]) {
    if (!byUser.has(member.user.id)) byUser.set(member.user.id, member);
  }
  const people = [...byUser.values()];
  const first = people[0];
  if (!first) return <span className="text-xs text-ink-3">未指定负责人</span>;

  const summary = (
    <>
      <MemberAvatars members={people} includeParticipants />
      <span className="min-w-0 truncate">{dutyLabel('requirement', first.duty)} {first.user.name}</span>
    </>
  );
  const compact = 'inline-flex min-w-0 max-w-full items-center gap-2 text-xs text-ink-2';
  if (people.length === 1) return <span className={compact}>{summary}</span>;

  return (
    <Popover
      button={summary}
      buttonTitle={`查看全部 ${people.length} 位成员`}
      buttonClassName={`${compact} rounded-md px-1.5 py-1 hover:bg-canvas focus-visible:outline-primary-500`}
      width={250}
      align="end"
    >
      {() => (
        <ul aria-label="需求成员" className="max-h-[55vh] overflow-y-auto p-2">
          {people.map(m => (
            <li key={m.user.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm">
              <Avatar user={m.user} size={24} />
              <span className="min-w-0 flex-1 break-words">{m.user.name}</span>
              <span className="text-right text-xs text-ink-3">{[dutyLabel('requirement', m.duty), m.role].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}

export function TeamOverview({ topicId }: { topicId?: string }) {
  const [expanded, setExpanded] = useState(false);
  const q = useQuery({
    queryKey: ['aggregate-overview', topicId ?? 'all'],
    queryFn: () => api.get<{ requirements: RequirementSummary[] }>('/api/aggregate', topicId ? { topicIds: [topicId] } : {}),
  });
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;

  const { recent, month, stale } = overviewGroups(q.data.requirements);
  const row = (r: RequirementSummary, old = false) => {
    const at = verifiedActivity(r);
    let dateLabel = old ? '暂无记录' : progressPhrase(r);
    if (at) dateLabel = old ? `最后有证 ${shortActivityDate(at)}` : `${progressPhrase(r)} · ${shortActivityDate(at)}`;

    return (
      <div key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line px-4 py-2.5 text-sm last:border-0">
        <div className="flex min-w-0 flex-[1_1_24rem] flex-wrap items-center gap-x-2 gap-y-1">
          <Link className="min-w-0 break-words font-medium text-ink hover:text-primary-600" to={`/requirements/${r.id}`}>{r.title}</Link>
          <span className="rounded-full bg-primary-50 px-2 py-0.5 text-xs text-primary-700">{REQUIREMENT_STATUS_LABELS[r.status]}</span>
          {!topicId && r.topic && <span className="text-xs text-ink-3">{r.topic.name}</span>}
          <span className="text-xs text-ink-3">{dateLabel}</span>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1">
          <ProgressMembers members={r.members} />
          {old && <Link className="text-xs text-primary-600" to={`/requirements/${r.id}#follow-up`}>补一句跟进</Link>}
        </div>
      </div>
    );
  };
  const list = (items: RequirementSummary[], key: string, old = false) => (
    <div className="rounded-lg border border-line bg-white">
      <FoldList items={items} pageSize={FOLD_PAGE} storageName={`overview:${topicId ?? 'all'}:${key}`} render={r => row(r, old)} />
    </div>
  );
  const section = (title: string, items: RequirementSummary[]) => items.length > 0 && (
    <section className="mt-6">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {list(items, title)}
    </section>
  );
  return (
    <div>
      {section('最近有进展', recent)}
      {section('本月', month)}
      {!recent.length && !month.length && <p className="mt-6 text-sm text-ink-3">近 30 天暂无可核实的进展。</p>}
      {stale.length > 0 && (
        <section className="mt-6">
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="mb-2 text-left text-sm text-ink-2 hover:text-ink">
            {expanded ? '▾' : '▸'} 在推进，但最近没有可核实的进展（{stale.length}）
          </button>
          {expanded && list(stale, 'stale', true)}
        </section>
      )}
      <Link className="mt-6 inline-block text-sm text-primary-600" to={topicId ? `/topics/${topicId}?tab=requirements&req.closed=1` : '/requirements?req.closed=1'}>更早和已完成的事项 → 需求</Link>
    </div>
  );
}
