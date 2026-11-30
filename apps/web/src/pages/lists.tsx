// 需求 / 任务列表视图（含筛选、列表 / 看板），Topic 页和未归类页共用。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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
import { Icon } from '../components/Icon.tsx';
import { filterButton, Picker } from '../components/Picker.tsx';
import { useQuickCreate } from '../components/QuickCreate.tsx';
import { RequirementList, TaskList } from '../components/rows.tsx';
import { Button, Checkbox, cx, EmptyState, ErrorState, Loading, Segmented } from '../components/ui.tsx';
import { isRecentlyClosed } from './progress-logic.ts';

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
          <span className={cx(value.length > 0 && 'text-primary-700')}>{text}</span>
          <Icon name="chevronDown" size={12} className="text-ink-3" />
        </>
      }
      buttonClassName={cx(filterButton, value.length > 0 && 'border-primary-200 bg-primary-50')}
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

export function RequirementsView({ topic }: { topic: TopicRef | null }) {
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
    queryKey: ['requirements', topic?.id ?? 'none', 'all'],
    queryFn: async () =>
      (await api.get<{ requirements: RequirementSummary[] }>('/api/aggregate', { topicIds: [topic?.id ?? 'none'] })).requirements,
  });
  const items = (q.data ?? []).filter(
    (r) =>
      (closed || !['done', 'cancelled'].includes(r.status) || isRecentlyClosed(r.closedAt)) &&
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
        <Checkbox checked={closed} onChange={setClosed} label="显示全部已结束" />

      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <RequirementList
          items={items}
          selectable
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
