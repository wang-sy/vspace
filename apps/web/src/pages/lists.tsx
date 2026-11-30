import { MemberAvatars } from '../components/Members.tsx';
// 需求 / 任务列表视图（含筛选、列表 / 看板），Topic 页和未归类页共用。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { RequirementSummary, TaskSummary, TopicRef } from '@vspace/core/contracts';
import {
  PRIORITIES,
  PRIORITY_LABELS,
  REQUIREMENT_STATUS_LABELS,
  REQUIREMENT_STATUSES,
  REQUIREMENT_TYPE_LABELS,
  REQUIREMENT_TYPES,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
} from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useUsers } from '../lib/hooks.ts';
import { shortDate } from '../lib/time.ts';
import { Icon } from '../components/Icon.tsx';
import { filterButton, Picker } from '../components/Picker.tsx';
import { useQuickCreate } from '../components/QuickCreate.tsx';
import { RequirementList, TaskList } from '../components/rows.tsx';
import { BlockedMark, Button, Checkbox, cx, EmptyState, ErrorState, Loading, PriorityMark, Segmented, StatusDot } from '../components/ui.tsx';

function MultiFilter({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const text = value.length === 0 ? label : value.length === 1 ? options.find((o) => o.value === value[0])?.label : `${label} · ${value.length}`;
  return (
    <Picker
      multiple
      button={
        <>
          <span className={cx(value.length > 0 && 'text-accent-700')}>{text}</span>
          <Icon name="chevronDown" size={12} className="text-ink-3" />
        </>
      }
      buttonClassName={cx(filterButton, value.length > 0 && 'border-accent-200 bg-accent-50')}
      options={options}
      selected={value}
      onPick={(v) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v])}
      clearLabel={value.length ? '清除筛选' : undefined}
      onClear={() => onChange([])}
    />
  );
}

function useUserOptions() {
  const users = useUsers();
  return (users.data ?? []).map((u) => ({ value: u.id, label: u.name }));
}

const BOARD: string[] = ['backlog', 'planned', 'in_progress', 'reviewing', 'ready', 'rolling_out', 'done'];

export function RequirementsView({ topic }: { topic: TopicRef | null }) {
  const [view, setView] = useState<'list' | 'board'>('list');
  const [status, setStatus] = useState<string[]>([]);
  const [type, setType] = useState<string[]>([]);
  const [priority, setPriority] = useState<string[]>([]);
  const [owner, setOwner] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [blocked, setBlocked] = useState(false);
  const [closed, setClosed] = useState(false);
  const userOptions = useUserOptions();
  const quick = useQuickCreate();
  const q = useQuery({
    queryKey: ['requirements', topic?.id ?? 'none', closed || view === 'board'],
    queryFn: () =>
      api.get<RequirementSummary[]>('/api/requirements', { topicId: topic?.id ?? 'none', includeClosed: closed || view === 'board', limit: 200 }),
  });
  const items = (q.data ?? []).filter(
    (r) =>
      (!status.length || status.includes(r.status)) &&
      (!type.length || type.includes(r.type)) &&
      (!priority.length || priority.includes(r.priority)) &&
      (!owner.length || r.members.some((m) => owner.includes(m.user.id))) &&
      (!roles.length || r.members.some((m) => m.role && roles.includes(m.role))) &&
      (!blocked || r.blocked),
  );
  const filtered = status.length + type.length + priority.length + owner.length + roles.length > 0 || blocked;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <MultiFilter label="状态" value={status} onChange={setStatus} options={REQUIREMENT_STATUSES.map((s) => ({ value: s, label: REQUIREMENT_STATUS_LABELS[s] }))} />
        <MultiFilter label="类型" value={type} onChange={setType} options={REQUIREMENT_TYPES.map((s) => ({ value: s, label: REQUIREMENT_TYPE_LABELS[s] }))} />
        <MultiFilter label="优先级" value={priority} onChange={setPriority} options={PRIORITIES.map((s) => ({ value: s, label: PRIORITY_LABELS[s] }))} />
        <MultiFilter label="成员" value={owner} onChange={setOwner} options={userOptions} />
        <MultiFilter label="角色" value={roles} onChange={setRoles} options={[...new Set((q.data ?? []).flatMap((r) => r.members.flatMap((m) => m.role ? [m.role] : [])))].map((role) => ({ value: role, label: role }))} />
        <Checkbox checked={blocked} onChange={setBlocked} label="只看阻塞" />
        {view === 'list' && <Checkbox checked={closed} onChange={setClosed} label="含已结束" />}
        <div className="ml-auto flex items-center gap-2">
          <Segmented
            value={view}
            onChange={setView}
            options={[
              { value: 'list', label: '列表', icon: 'list' },
              { value: 'board', label: '看板', icon: 'board' },
            ]}
          />
        </div>
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : view === 'board' ? (
        <Board items={items} />
      ) : (
        <RequirementList
          items={items}
          showTopic={false}
          empty={
            filtered ? (
              <EmptyState compact icon="search" title="没有符合筛选条件的需求" />
            ) : (
              <EmptyState
                icon="list"
                title={topic ? '这个 Topic 还没有需求' : '没有未归类的需求'}
                hint={topic ? '新建一个，或从想法池把想法转过来。' : '没选 Topic 的需求会出现在这里。'}
                action={topic && <Button icon="plus" onClick={() => quick('requirement', { topic })}>新建需求</Button>}
              />
            )
          }
        />
      )}
    </div>
  );
}

function Board({ items }: { items: RequirementSummary[] }) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:-mx-8 sm:px-8">
      <div className="flex gap-3">
        {BOARD.map((s) => {
          const col = items.filter((r) => r.status === s);
          return (
            <div key={s} className="w-64 shrink-0 rounded-lg bg-canvas p-2">
              <div className="mb-2 flex items-center gap-2 px-1 text-[13px] font-medium text-ink-2">
                <StatusDot status={s} />
                {REQUIREMENT_STATUS_LABELS[s as keyof typeof REQUIREMENT_STATUS_LABELS]}
                <span className="font-normal text-ink-3">{col.length}</span>
              </div>
              <div className="space-y-2">
                {col.map((r) => (
                  <Link key={r.id} to={`/requirements/${r.id}`} className="block rounded-md border border-line bg-white p-2.5 text-sm shadow-[0_1px_0_rgba(0,0,0,0.02)] hover:border-ink-3/40">
                    <div className="line-clamp-2">{r.title}</div>
                    <div className="mt-2 flex items-center gap-2 text-[12px] text-ink-3">
                      <PriorityMark priority={r.priority} />
                      {r.blocked && <BlockedMark reason={r.blockedReason} />}
                      {r.taskCounts.total > 0 && <span>{r.taskCounts.done}/{r.taskCounts.total}</span>}
                      {r.dueDate && <span>{shortDate(r.dueDate)}</span>}
                      <span className="ml-auto">
                        <MemberAvatars members={r.members} />
                      </span>
                    </div>
                  </Link>
                ))}
                {col.length === 0 && <div className="px-1 py-3 text-center text-[12px] text-ink-3">空</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function TasksView({ topic }: { topic: TopicRef | null }) {
  const [scope, setScope] = useState<'direct' | 'all'>('all');
  const [status, setStatus] = useState<string[]>([]);
  const [assignee, setAssignee] = useState<string[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [closed, setClosed] = useState(false);
  const userOptions = useUserOptions();
  const quick = useQuickCreate();
  const q = useQuery({
    queryKey: ['tasks', topic?.id ?? 'none', scope, closed],
    queryFn: () =>
      api.get<TaskSummary[]>('/api/tasks', {
        ...(topic ? { topicId: topic.id, directOnly: scope === 'direct' || undefined } : { requirementId: 'none', topicId: 'none' }),
        includeClosed: closed,
        limit: 200,
      }),
  });
  const items = (q.data ?? []).filter(
    (t) => (!status.length || status.includes(t.status)) && (!assignee.length || t.members.some((m) => assignee.includes(m.user.id))) && (!roles.length || t.members.some((m) => m.role && roles.includes(m.role))),
  );
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {topic && (
          <Segmented
            value={scope}
            onChange={setScope}
            options={[
              { value: 'all', label: '全部任务' },
              { value: 'direct', label: '不属于需求的' },
            ]}
          />
        )}
        <MultiFilter label="状态" value={status} onChange={setStatus} options={TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_LABELS[s] }))} />
        <MultiFilter label="成员" value={assignee} onChange={setAssignee} options={userOptions} />
        <MultiFilter label="角色" value={roles} onChange={setRoles} options={[...new Set((q.data ?? []).flatMap((t) => t.members.flatMap((m) => m.role ? [m.role] : [])))].map((role) => ({ value: role, label: role }))} />
        <Checkbox checked={closed} onChange={setClosed} label="含已结束" />
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <TaskList
          items={items}
          empty={
            status.length || assignee.length || roles.length ? (
              <EmptyState compact icon="search" title="没有符合筛选条件的任务" />
            ) : (
              <EmptyState
                icon="check"
                title={topic ? '还没有任务' : '没有未归类的任务'}
                hint={topic ? '零碎的事可以直接建任务，不必先建需求。' : '既不属于需求、也没选 Topic 的任务会出现在这里。'}
                action={topic && <Button icon="plus" onClick={() => quick('task', { topic })}>新建任务</Button>}
              />
            )
          }
        />
      )}
    </div>
  );
}
