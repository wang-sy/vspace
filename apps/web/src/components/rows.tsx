import { dutyLabel, MemberAvatars } from './Members.tsx';
// 列表行：需求、任务、想法。行内可以直接改状态和执行人，点击进入详情。
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import type { IdeaSummary, MemberRef, RequirementDetail, RequirementSummary, TaskSummary } from '@vspace/core/contracts';
import { REQUIREMENT_STATUS_LABELS, REQUIREMENT_TYPE_LABELS, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { daysUntil, shortDate, since } from '../lib/time.ts';
import { useReasonDialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { StatusPicker } from './pickers.tsx';
import { Avatar, BlockedMark, cx, EmptyState, PriorityMark, StatusBadge, TagChip, Time } from './ui.tsx';
import { useFinishRequirements } from './FinishRequirement.tsx';
import { useFoldState } from './FoldList.tsx';
import { SEARCH_REQUIREMENT_PAGE_SIZE, SEARCH_TASK_PAGE_SIZE } from './Pagination.tsx';
import { activityOrder, staleLabel } from './activity-logic.ts';
import { EvidenceList } from './EvidenceList.tsx';


export function Row({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  const navigate = useNavigate();
  return (
    <div
      role="link"
      data-row-href={to}
      tabIndex={0}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a,button,input')) return;
        if (e.metaKey || e.ctrlKey) window.open(to, '_blank');
        else navigate(to);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) navigate(to);
      }}
      className={cx(
        'group flex min-h-12 cursor-pointer items-center gap-2.5 border-b border-line-2 px-4 py-2.5 last:border-b-0 hover:bg-canvas focus:bg-canvas focus-visible:outline-2 focus-visible:outline-primary-400',
        className,
      )}
    >
      {children}
    </div>
  );
}

function MyDuties({ members, userId, type }: { members: MemberRef[]; userId?: string; type: 'task' | 'requirement' }) {
  if (!userId) return null;
  const mine = members.filter((m) => m.user.id === userId);
  if (!mine.length) return null;
  return <span className="shrink-0 text-[11px] text-ink-3">{mine.map((m) => `${dutyLabel(type, m.duty)}${m.role ? ` · ${m.role}` : ''}`).join('、')}</span>;
}

function Due({ date, closed }: { date: string | null; closed: boolean }) {
  if (!date) return null;
  const days = daysUntil(date);
  return (
    <span
      title={`预计 ${date}`}
      className={cx(
        'hidden shrink-0 text-[12px] whitespace-nowrap sm:inline',
        !closed && days < 0 ? 'text-red-600' : !closed && days <= 3 ? 'text-amber-700' : 'text-ink-3',
      )}
    >
      {shortDate(date)}
    </span>
  );
}

const REQ_CLOSED = ['done', 'cancelled'];
const TASK_CLOSED = ['done', 'cancelled'];

/** 需要原因的状态变更在这里统一处理。 */
function useStatusChange(kind: 'requirements' | 'tasks') {
  const update = useAction(({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
    api.patch(`/api/${kind}/${id}`, patch),
  );
  const [ask, dialog] = useReasonDialog();
  const change = (id: string, status: string) => {
    if (kind === 'requirements' && (status === 'paused' || status === 'cancelled')) {
      ask({
        title: status === 'paused' ? '暂停需求' : '取消需求',
        label: status === 'cancelled' ? '未完成的任务会一起取消。请写下原因：' : '请写下暂停的原因：',
        required: true,
        danger: status === 'cancelled',
        confirm: status === 'paused' ? '暂停' : '取消需求',
        onSubmit: (reason) => update.mutate({ id, patch: { status, reason } }),
      });
    } else update.mutate({ id, patch: { status } });
  };
  return { change, dialog, update };
}

export function RequirementList({
  items,
  showTopic = true,
  empty,
  userId,
  selectable = false,
  pageParam = 'reqPage',
}: {
  items: RequirementSummary[];
  showTopic?: boolean;
  empty?: ReactNode;
  userId?: string;
  selectable?: boolean;
  filtered?: boolean;
  storageName?: string;
  paginate?: boolean;
  pageParam?: string;
}) {
  const { change, dialog } = useStatusChange('requirements');
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useFoldState<string[]>('requirements', []);
  const finish = useFinishRequirements();
  if (!items.length) return <>{empty ?? <EmptyState compact title="暂无需求" />}</>;
  return (
    <div className="rounded-lg border border-line bg-white">
      {selectable && selected.length > 0 && <button className="m-2 text-sm text-primary-600" onClick={() => { const chosen = items.filter((r) => selected.includes(r.id)); finish.finish(chosen.map((r) => r.id), chosen.reduce((n, r) => n + r.taskCounts.open, 0)); }}>批量完成</button>}
      <EvidenceList label="需求" pageParam={pageParam} pageSize={SEARCH_REQUIREMENT_PAGE_SIZE} items={activityOrder(items)} statusLabels={REQUIREMENT_STATUS_LABELS} render={(r) => {
        const closed = REQ_CLOSED.includes(r.status);
        return (
          <div key={r.id}><Row to={`/requirements/${r.id}`}>
            {selectable && <input className="h-4 w-4 cursor-pointer appearance-none rounded border border-line bg-white checked:border-primary-600 checked:bg-primary-600 checked:bg-[linear-gradient(135deg,transparent_40%,white_40%,white_52%,transparent_52%)]" aria-label={`选择${r.title}`} type="checkbox" checked={selected.includes(r.id)} onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id))} />}
            <StatusPicker compact type="requirement" value={r.status} onChange={(s) => s === 'done' ? finish.finish([r.id], r.taskCounts.open) : change(r.id, s)} />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <PriorityMark priority={r.priority} />
              {r.type === 'bug' && (
                <span className="shrink-0 text-[12px] text-red-600">{REQUIREMENT_TYPE_LABELS.bug}</span>
              )}
              <span className={cx('truncate', closed && 'text-ink-3 line-through decoration-ink-3/40')}>{r.title}</span>
              {staleLabel(r) && <span className="text-xs text-ink-3">{staleLabel(r)}</span>}
              {r.blocked && <BlockedMark reason={r.blockedReason} />}
              <span className="hidden min-w-0 shrink items-center gap-1 overflow-hidden md:flex">
                {r.tags.slice(0, 3).map((t) => (
                  <TagChip key={t.id} tag={t} />
                ))}
              </span>
            </div>
            {showTopic && r.topic && (
              <Link
                to={`/topics/${r.topic.id}`}
                className="hidden max-w-32 shrink-0 truncate text-[12px] text-ink-3 hover:text-ink-2 lg:inline"
              >
                {r.topic.name}
              </Link>
            )}
            <Due date={r.dueDate} closed={closed} />
            <MyDuties members={r.members} userId={userId} type="requirement" />
            <MemberAvatars members={r.members} />
            {!closed && <button className="text-xs text-primary-600" onClick={() => finish.finish([r.id], r.taskCounts.open)}>完成</button>}
            <button aria-expanded={expanded.includes(r.id)} className="shrink-0 text-xs text-ink-3" onClick={() => setExpanded((prev) => prev.includes(r.id) ? prev.filter((id) => id !== r.id) : [...prev, r.id])}>{expanded.includes(r.id) ? '▾' : '▸'} 任务</button>
          </Row>{expanded.includes(r.id) && <RequirementTasks id={r.id} closed={closed}/>}</div>
        );
      }} />
      {dialog}
      {finish.dialog}
    </div>
  );
}

function RequirementTasks({ id }: { id: string; closed: boolean }) {
  const q = useQuery({ queryKey: ['requirement', id], queryFn: () => api.get<RequirementDetail>(`/api/requirements/${id}`) });
  const open = (q.data?.tasks ?? []).filter((t) => !TASK_CLOSED.includes(t.status));
  const done = (q.data?.tasks ?? []).filter((t) => TASK_CLOSED.includes(t.status));
  return <div className="ml-8 p-2">{q.isLoading && <span>加载中…</span>}{q.isError && <button onClick={() => void q.refetch()}>加载失败，重试</button>}{open.length > 0 && <TaskList items={open} showRequirement={false} pageParam={`requirement-${id}-open-task-page`}/>} {done.length > 0 && <details><summary className="text-xs text-ink-3">已结束任务</summary><TaskList items={done} showRequirement={false} pageParam={`requirement-${id}-done-task-page`}/></details>}</div>;
}

export function TaskList({
  items,
  showRequirement = true,
  empty,
  userId,
  pageParam = 'taskPage',
}: {
  items: TaskSummary[];
  showRequirement?: boolean;
  empty?: ReactNode;
  userId?: string;
  filtered?: boolean;
  storageName?: string;
  paginate?: boolean;
  prioritizeActive?: boolean;
  pageParam?: string;
}) {
  const { change, dialog } = useStatusChange('tasks');
  if (!items.length) return <>{empty ?? <EmptyState compact title="暂无任务" />}</>;
  return (
    <div className="rounded-lg border border-line bg-white">
      <EvidenceList label="任务" pageParam={pageParam} pageSize={SEARCH_TASK_PAGE_SIZE} items={activityOrder(items)} statusLabels={TASK_STATUS_LABELS} render={(t) => {
        const closed = TASK_CLOSED.includes(t.status);
        return (
          <Row key={t.id} to={`/tasks/${t.id}`}>
            <StatusPicker compact type="task" value={t.status} onChange={(s) => change(t.id, s)} />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <PriorityMark priority={t.priority} />
              {t.type === 'bug' && <span className="shrink-0 text-[12px] text-red-600">Bug</span>}
              <span className={cx('truncate', closed && 'text-ink-3 line-through decoration-ink-3/40')}>{t.title}</span>
              {staleLabel(t) && <span className="text-xs text-ink-3">{staleLabel(t)}</span>}
              {t.blocked && <BlockedMark reason={t.blockedReason} />}
              <span className="hidden min-w-0 shrink items-center gap-1 overflow-hidden md:flex">
                {t.tags.slice(0, 2).map((tag) => (
                  <TagChip key={tag.id} tag={tag} />
                ))}
              </span>
            </div>
            {showRequirement && t.requirement && (
              <Link
                to={`/requirements/${t.requirement.id}`}
                className="hidden max-w-44 shrink-0 truncate text-[12px] text-ink-3 hover:text-ink-2 lg:inline"
                title={`所属需求：${t.requirement.title}`}
              >
                {t.requirement.title}
              </Link>
            )}
            <Due date={t.dueDate} closed={closed} />
            <MyDuties members={t.members} userId={userId} type="task" />
            <MemberAvatars members={t.members} />
          </Row>
        );
      }} />
      {dialog}
    </div>
  );
}

export function IdeaList({ items, empty }: { items: IdeaSummary[]; empty?: ReactNode }) {
  if (!items.length) return <>{empty ?? <EmptyState compact title="暂无想法" />}</>;
  return (
    <div className="rounded-lg border border-line bg-white">
      {items.map((idea) => (
        <Row key={idea.id} to={`/ideas/${idea.id}`}>
          <span className="w-[68px] shrink-0">
            <StatusBadge type="idea" status={idea.status} />
          </span>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate">{idea.title}</span>
            <span className="hidden min-w-0 shrink items-center gap-1 overflow-hidden sm:flex">
              {idea.tags.slice(0, 3).map((t) => (
                <TagChip key={t.id} tag={t} />
              ))}
            </span>
          </div>
          {idea.commentCount > 0 && (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-[12px] text-ink-3" title="评论数">
              <Icon name="reply" size={12} />
              {idea.commentCount}
            </span>
          )}
          <Time iso={idea.lastActivityAt} className="hidden shrink-0 text-[12px] text-ink-3 sm:inline" />
          <Avatar user={idea.proposer} size={22} />
        </Row>
      ))}
    </div>
  );
}

/** 被阻塞的需求和任务，显示原因和时长。 */
export function BlockedList({ items, userId }: { items: (RequirementSummary | TaskSummary)[]; userId?: string }) {
  if (!items.length) return <EmptyState compact title="没有被阻塞的事项" />;
  return (
    <div className="rounded-lg border border-line bg-white">
      {items.map((item) => {
        const isTask = 'assignee' in item;
        return (
          <Row key={item.id} to={isTask ? `/tasks/${item.id}` : `/requirements/${item.id}`}>
            <span className="shrink-0 text-[12px] text-ink-3">{isTask ? '任务' : '需求'}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate">{item.title}</div>
              {item.blockedReason && (
                <div className="truncate text-[12px] text-red-600">{item.blockedReason}</div>
              )}
            </div>
            {item.blockedAt && (
              <span className="shrink-0 text-[12px] text-ink-3">已阻塞 {since(item.blockedAt)}</span>
            )}
            <MyDuties members={item.members} userId={userId} type={isTask ? 'task' : 'requirement'} />
            <MemberAvatars members={item.members} />
          </Row>
        );
      })}
    </div>
  );
}
