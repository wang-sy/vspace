// 列表行：需求、任务、想法。行内可以直接改状态和执行人，点击进入详情。
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { IdeaSummary, RequirementSummary, TaskSummary } from '@vspace/core/contracts';
import { REQUIREMENT_TYPE_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { daysUntil, shortDate, since } from '../lib/time.ts';
import { useReasonDialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { StatusPicker, UserPicker } from './pickers.tsx';
import { Avatar, BlockedMark, cx, EmptyState, PriorityMark, StatusBadge, TagChip, Time } from './ui.tsx';

function Row({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  const navigate = useNavigate();
  return (
    <div
      role="link"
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
        'group flex min-h-10 cursor-pointer items-center gap-2.5 border-b border-line-2 px-2 py-1.5 last:border-b-0 hover:bg-canvas focus:bg-canvas focus:outline-none',
        className,
      )}
    >
      {children}
    </div>
  );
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
}: {
  items: RequirementSummary[];
  showTopic?: boolean;
  empty?: ReactNode;
}) {
  const { change, dialog, update } = useStatusChange('requirements');
  if (!items.length) return <>{empty ?? <EmptyState compact title="暂无需求" />}</>;
  return (
    <div className="rounded-lg border border-line bg-white">
      {items.map((r) => {
        const closed = REQ_CLOSED.includes(r.status);
        return (
          <Row key={r.id} to={`/requirements/${r.id}`}>
            <StatusPicker compact type="requirement" value={r.status} onChange={(s) => change(r.id, s)} />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <PriorityMark priority={r.priority} />
              {r.type === 'bug' && (
                <span className="shrink-0 text-[12px] text-red-600">{REQUIREMENT_TYPE_LABELS.bug}</span>
              )}
              <span className={cx('truncate', closed && 'text-ink-3 line-through decoration-ink-3/40')}>{r.title}</span>
              {r.blocked && <BlockedMark reason={r.blockedReason} />}
              <span className="hidden min-w-0 shrink items-center gap-1 overflow-hidden md:flex">
                {r.tags.slice(0, 3).map((t) => (
                  <TagChip key={t.id} tag={t} />
                ))}
              </span>
            </div>
            {r.taskCounts.total > 0 && (
              <span className="hidden shrink-0 text-[12px] text-ink-3 sm:inline" title="已完成 / 全部任务">
                {r.taskCounts.done}/{r.taskCounts.total}
              </span>
            )}
            {showTopic && r.topic && (
              <Link
                to={`/topics/${r.topic.id}`}
                className="hidden max-w-32 shrink-0 truncate text-[12px] text-ink-3 hover:text-ink-2 lg:inline"
              >
                {r.topic.name}
              </Link>
            )}
            <Due date={r.dueDate} closed={closed} />
            <UserPicker
              value={r.owner}
              onChange={(ownerId) => update.mutate({ id: r.id, patch: { ownerId } })}
              buttonClassName="inline-flex shrink-0 rounded-full p-0.5 hover:bg-line"
              button={<Avatar user={r.owner} size={22} />}
              clearLabel="不指定负责人"
            />
          </Row>
        );
      })}
      {dialog}
    </div>
  );
}

export function TaskList({
  items,
  showRequirement = true,
  empty,
}: {
  items: TaskSummary[];
  showRequirement?: boolean;
  empty?: ReactNode;
}) {
  const { change, dialog, update } = useStatusChange('tasks');
  if (!items.length) return <>{empty ?? <EmptyState compact title="暂无任务" />}</>;
  return (
    <div className="rounded-lg border border-line bg-white">
      {items.map((t) => {
        const closed = TASK_CLOSED.includes(t.status);
        return (
          <Row key={t.id} to={`/tasks/${t.id}`}>
            <StatusPicker compact type="task" value={t.status} onChange={(s) => change(t.id, s)} />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <PriorityMark priority={t.priority} />
              {t.type === 'bug' && <span className="shrink-0 text-[12px] text-red-600">Bug</span>}
              <span className={cx('truncate', closed && 'text-ink-3 line-through decoration-ink-3/40')}>{t.title}</span>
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
            <UserPicker
              value={t.assignee}
              onChange={(assigneeId) => update.mutate({ id: t.id, patch: { assigneeId } })}
              buttonClassName="inline-flex shrink-0 rounded-full p-0.5 hover:bg-line"
              button={<Avatar user={t.assignee} size={22} />}
              clearLabel="不指定执行人"
            />
          </Row>
        );
      })}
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
export function BlockedList({ items }: { items: (RequirementSummary | TaskSummary)[] }) {
  if (!items.length) return <EmptyState compact title="没有被阻塞的事项" />;
  return (
    <div className="rounded-lg border border-line bg-white">
      {items.map((item) => {
        const isTask = 'assignee' in item;
        const person = isTask ? item.assignee : item.owner;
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
            <Avatar user={person} size={22} />
          </Row>
        );
      })}
    </div>
  );
}
