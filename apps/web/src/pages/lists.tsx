// 需求 / 任务列表视图（含筛选、列表 / 看板），Topic 页和未归类页共用。
import { useSearchParams } from 'react-router-dom';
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
import { listFilterValues, setListFilter } from './list-filters.ts';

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

function useListFilters(prefix: string) {
  const [params, setParams] = useSearchParams();
  const get = (key: string) => params.get(`${prefix}.${key}`) ?? '';
  const set = (key: string, value: string) => {
    setParams(setListFilter(params, prefix, key, value), { replace: true });
  };
  const array = (key: string): [string[], (value: string[]) => void] => [listFilterValues(params, prefix, key), value => set(key, value.join(','))];
  const flag = (key: string): [boolean, (value: boolean) => void] => [get(key) === '1', value => set(key, value ? '1' : '')];
  return { get, set, array, flag };
}

export function RequirementsView({ topic, all = false }: { topic: TopicRef | null; all?: boolean }) {
  const filters = useListFilters('req');
  const [status, setStatus] = filters.array('status');
  const [type, setType] = filters.array('type');
  const [priority, setPriority] = filters.array('priority');
  const [owner, setOwner] = filters.array('owner');
  const [roles, setRoles] = filters.array('roles');
  const [blocked, setBlocked] = filters.flag('blocked');
  const closed = true;
  const userOptions = useUserOptions();
  const quick = useQuickCreate();
  const q = useQuery({
    queryKey: ['requirements', all ? 'global' : topic?.id ?? 'none', 'all'],
    queryFn: async () =>
      (await api.get<{ requirements: RequirementSummary[] }>('/api/aggregate', all ? {} : { topicIds: [topic?.id ?? 'none'] })).requirements,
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
        {REQUIREMENT_STATUSES.map(s => <button key={s} type="button" aria-pressed={status.includes(s)} className={cx(filterButton, status.includes(s) && 'border-primary-200 bg-primary-50 text-primary-700')} onClick={() => setStatus(status.includes(s) ? status.filter(v => v !== s) : [...status,s])}>{REQUIREMENT_STATUS_LABELS[s]}</button>)}
        <MultiFilter label="类型" value={type} onChange={setType} options={REQUIREMENT_TYPES.map((s) => ({ value: s, label: REQUIREMENT_TYPE_LABELS[s] }))} />
        <MultiFilter label="优先级" value={priority} onChange={setPriority} options={PRIORITIES.map((s) => ({ value: s, label: PRIORITY_LABELS[s] }))} />
        <MultiFilter label="成员" value={owner} onChange={setOwner} options={userOptions} />
        <MultiFilter label="角色" value={roles} onChange={setRoles} options={[...new Set((q.data ?? []).flatMap((r) => r.members.flatMap((m) => m.role ? [m.role] : [])))].map((role) => ({ value: role, label: role }))} />
        <Checkbox checked={blocked} onChange={setBlocked} label="只看阻塞" />


      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <RequirementList
          storageName="topic-requirements"
          items={items}
          filtered={filtered || closed}
          selectable
          showTopic={all}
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
  const filters = useListFilters('task');
  const scope: 'direct' | 'all' = filters.get('scope') === 'direct' ? 'direct' : 'all';
  const setScope = (value: 'direct' | 'all') => filters.set('scope', value === 'all' ? '' : value);
  const [status, setStatus] = filters.array('status');
  const [assignee, setAssignee] = filters.array('assignee');
  const [roles, setRoles] = filters.array('roles');
  const [closed, setClosed] = filters.flag('closed');
  const userOptions = useUserOptions();
  const quick = useQuickCreate();
  const q = useQuery({
    queryKey: ['tasks', topic?.id ?? 'none', scope, closed, status, assignee, roles],
    queryFn: async () => {
      const data = await api.get<{ tasks: TaskSummary[] }>('/api/aggregate', { topicIds: [topic?.id ?? 'none'], includeTasks: true });
      const includeClosed = closed || Boolean(status.length || assignee.length || roles.length);
      return data.tasks.filter(t => (scope !== 'direct' || !t.requirement) && (includeClosed || !['done', 'cancelled'].includes(t.status)));
    },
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
          storageName="topic-tasks"
          items={items}
          filtered={Boolean(status.length || assignee.length || roles.length)}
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
