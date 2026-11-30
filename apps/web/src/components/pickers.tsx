// 业务字段选择器：状态、优先级、类型、人、Topic、标签、需求、日期。
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  NodeRef,
  NodeType,
  Priority,
  RequirementSummary,
  TagRef,
  TopicRef,
  UserRef,
} from '@vspace/core/contracts';
import {
  IDEA_STATUSES,
  IDEA_STATUS_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  REQUIREMENT_STATUSES,
  REQUIREMENT_STATUS_LABELS,
  REQUIREMENT_TYPES,
  REQUIREMENT_TYPE_LABELS,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useTags, useTopics, useUsers } from '../lib/hooks.ts';
import { daysUntil, shortDate, todayString } from '../lib/time.ts';
import { Icon } from './Icon.tsx';
import { fieldButton, Picker, PickerPanel, Popover } from './Picker.tsx';
import { Avatar, cx, PriorityMark, StatusBadge, StatusDot, TagChip, UserChip } from './ui.tsx';

const STATUS_OPTIONS: Record<Exclude<NodeType, 'topic'>, { values: readonly string[]; labels: Record<string, string> }> = {
  requirement: { values: REQUIREMENT_STATUSES, labels: REQUIREMENT_STATUS_LABELS },
  task: { values: TASK_STATUSES, labels: TASK_STATUS_LABELS },
  idea: { values: IDEA_STATUSES, labels: IDEA_STATUS_LABELS },
};

export function StatusPicker({
  type,
  value,
  onChange,
  disabled,
  exclude = [],
  compact,
}: {
  type: Exclude<NodeType, 'topic'>;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  exclude?: string[];
  compact?: boolean;
}) {
  const { values, labels } = STATUS_OPTIONS[type];
  return (
    <Picker
      disabled={disabled}
      buttonTitle="修改状态"
      buttonClassName={compact ? 'inline-flex items-center rounded px-1 -mx-1 hover:bg-line-2' : fieldButton}
      button={<StatusBadge type={type} status={value} />}
      width={200}
      searchable={false}
      options={values
        .filter((v) => !exclude.includes(v) || v === value)
        .map((v) => ({ value: v, label: labels[v] ?? v, icon: <StatusDot status={v} /> }))}
      selected={[value]}
      onPick={(v) => v !== value && onChange(v)}
    />
  );
}

export function PriorityPicker({
  value,
  onChange,
  disabled,
}: {
  value: Priority;
  onChange: (v: Priority) => void;
  disabled?: boolean;
}) {
  return (
    <Picker
      disabled={disabled}
      buttonClassName={fieldButton}
      button={
        <>
          <PriorityMark priority={value} showLow />
          <span className="text-ink-2">{PRIORITY_LABELS[value].slice(3)}</span>
        </>
      }
      width={180}
      searchable={false}
      options={PRIORITIES.map((p) => ({
        value: p,
        label: PRIORITY_LABELS[p].slice(3),
        icon: <PriorityMark priority={p} showLow />,
      }))}
      selected={[value]}
      onPick={(v) => v !== value && onChange(v as Priority)}
    />
  );
}

export function TypePicker({
  kind,
  value,
  onChange,
  disabled,
}: {
  kind: 'requirement' | 'task';
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const labels: Record<string, string> = kind === 'requirement' ? REQUIREMENT_TYPE_LABELS : TASK_TYPE_LABELS;
  const values: readonly string[] = kind === 'requirement' ? REQUIREMENT_TYPES : TASK_TYPES;
  return (
    <Picker
      disabled={disabled}
      buttonClassName={fieldButton}
      button={<span>{labels[value]}</span>}
      width={180}
      searchable={false}
      options={values.map((v) => ({ value: v, label: labels[v] ?? v }))}
      selected={[value]}
      onPick={(v) => v !== value && onChange(v)}
    />
  );
}

function useUserOptions() {
  const users = useUsers();
  return (users.data ?? []).map((u) => ({ value: u.id, label: u.name, icon: <Avatar user={u} size={18} /> }));
}

export function UserPicker({
  value,
  onChange,
  empty = '未指定',
  clearLabel = '不指定',
  disabled,
  button,
  buttonClassName,
}: {
  value: UserRef | null;
  onChange: (id: string | null) => void;
  empty?: string;
  clearLabel?: string;
  disabled?: boolean;
  button?: ReactNode;
  buttonClassName?: string;
}) {
  const options = useUserOptions();
  return (
    <Picker
      disabled={disabled}
      buttonClassName={buttonClassName ?? fieldButton}
      button={button ?? <UserChip user={value} empty={empty} />}
      placeholder="搜索成员"
      searchable
      options={options}
      selected={value ? [value.id] : []}
      clearLabel={clearLabel}
      onClear={value ? () => onChange(null) : undefined}
      onPick={(id) => id !== value?.id && onChange(id)}
    />
  );
}

export function UsersPicker({
  value,
  onChange,
  disabled,
}: {
  value: UserRef[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const options = useUserOptions();
  const ids = value.map((u) => u.id);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((u) => (
        <span key={u.id} className="inline-flex items-center gap-1 text-sm">
          <Avatar user={u} size={18} />
          {u.name}
        </span>
      ))}
      <Picker
        disabled={disabled}
        multiple
        buttonClassName={cx(fieldButton, 'text-ink-3')}
        button={value.length ? <Icon name="edit" size={14} /> : <span>添加</span>}
        buttonTitle="编辑参与人"
        placeholder="搜索成员"
        searchable
        options={options}
        selected={ids}
        onPick={(id) => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])}
      />
    </div>
  );
}

export function TopicPicker({
  value,
  onChange,
  disabled,
  empty = '未归类',
  buttonClassName,
}: {
  value: TopicRef | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
  empty?: string;
  buttonClassName?: string;
}) {
  const topics = useTopics();
  return (
    <Picker
      disabled={disabled}
      buttonClassName={buttonClassName ?? fieldButton}
      button={
        <span className={cx('inline-flex min-w-0 items-center gap-1.5', !value && 'text-ink-3')}>
          <Icon name="hash" size={14} className="shrink-0 text-ink-3" />
          <span className="truncate">{value?.name ?? empty}</span>
        </span>
      }
      placeholder="搜索 Topic"
      searchable
      options={(topics.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
      selected={value ? [value.id] : []}
      clearLabel="不归入任何 Topic"
      onClear={value ? () => onChange(null) : undefined}
      onPick={(id) => id !== value?.id && onChange(id)}
    />
  );
}

/** 标签：行内展示 + 搜索补全 + 直接新建。onChange 传回标签名列表。 */
export function TagPicker({
  value,
  onChange,
  disabled,
  compact,
}: {
  value: TagRef[];
  onChange: (names: string[]) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const tags = useTags();
  const names = value.map((t) => t.name);
  const all = (tags.data ?? []).filter((t) => !t.archived);
  const toggle = (name: string) =>
    onChange(names.includes(name) ? names.filter((n) => n !== name) : [...names, name]);
  return (
    <div className="flex flex-wrap items-center gap-1">
      {value.map((t) => (
        <TagChip key={t.id} tag={t} onRemove={disabled ? undefined : () => toggle(t.name)} />
      ))}
      {!disabled && (
        <Picker
          multiple
          buttonClassName={cx(
            'inline-flex h-[20px] items-center gap-0.5 rounded px-1 text-[12px] text-ink-3 hover:bg-line-2 hover:text-ink-2',
          )}
          button={
            <>
              <Icon name="plus" size={12} />
              {(!compact || value.length === 0) && '标签'}
            </>
          }
          buttonTitle="添加标签"
          placeholder="搜索或新建标签"
          searchable
          options={all.map((t) => ({
            value: t.name,
            label: t.name,
            hint: t.usage ? String(t.usage) : undefined,
            icon: <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: t.color ?? '#9aa3ad' }} />,
          }))}
          selected={names}
          onPick={toggle}
          onCreate={(q) => !names.includes(q) && onChange([...names, q])}
          createLabel={(q) => `新建标签「${q}」`}
          emptyText="还没有标签，输入名称即可新建"
        />
      )}
    </div>
  );
}

/** 选择所属需求（未结束的需求），可清空。 */
export function RequirementPicker({
  value,
  onChange,
  disabled,
  topicId,
}: {
  value: NodeRef | null;
  onChange: (id: string | null, ref: NodeRef | null) => void;
  disabled?: boolean;
  topicId?: string;
}) {
  const [open, setOpen] = useState(false);
  const reqs = useQuery({
    queryKey: ['requirements', 'picker', topicId ?? ''],
    queryFn: () => api.get<RequirementSummary[]>('/api/requirements', { topicId, limit: 200 }),
    enabled: open,
  });
  return (
    <Popover
      disabled={disabled}
      buttonClassName={fieldButton}
      onOpenChange={setOpen}
      width={320}
      button={
        <span className={cx('truncate', !value && 'text-ink-3')}>{value ? value.title : '不属于任何需求'}</span>
      }
    >
      {(close) =>
        reqs.isLoading ? (
          <div className="px-3 py-4 text-center text-[13px] text-ink-3">加载中…</div>
        ) : (
          <PickerPanelLazy
            close={close}
            value={value}
            onChange={onChange}
            items={reqs.data ?? []}
          />
        )
      }
    </Popover>
  );
}

function PickerPanelLazy({
  close,
  value,
  onChange,
  items,
}: {
  close: () => void;
  value: NodeRef | null;
  onChange: (id: string | null, ref: NodeRef | null) => void;
  items: RequirementSummary[];
}) {
  return (
    <PickerPanel
      close={close}
      searchable
      placeholder="搜索需求"
      options={items.map((r) => ({
        value: r.id,
        label: r.title,
        hint: r.topic?.name ?? '未归类',
        icon: <StatusDot status={r.status} />,
      }))}
      selected={value ? [value.id] : []}
      clearLabel="不属于任何需求"
      onClear={value ? () => onChange(null, null) : undefined}
      onPick={(id) => {
        const r = items.find((x) => x.id === id);
        if (r && id !== value?.id) onChange(id, { type: 'requirement', id, title: r.title, status: r.status });
      }}
      emptyText="没有进行中的需求"
    />
  );
}

function nextMonday(): string {
  const d = new Date();
  const add = ((8 - d.getDay()) % 7) || 7;
  return todayString(add);
}

/** 日期：常用快捷项 + 日历输入。 */
export function DatePicker({
  value,
  onChange,
  empty = '未设置',
  disabled,
  warnOverdue,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  empty?: string;
  disabled?: boolean;
  warnOverdue?: boolean;
}) {
  const overdue = warnOverdue && value && daysUntil(value) < 0;
  return (
    <Popover
      disabled={disabled}
      buttonClassName={fieldButton}
      width={240}
      button={
        <span className={cx('inline-flex items-center gap-1.5', !value && 'text-ink-3', overdue && 'text-red-600')}>
          <Icon name="calendar" size={14} className="shrink-0 opacity-70" />
          {value ? shortDate(value) : empty}
          {overdue && <span className="text-[12px]">已过期</span>}
        </span>
      }
    >
      {(close) => {
        const pick = (v: string | null) => {
          if (v !== value) onChange(v);
          close();
        };
        const quick: [string, string][] = [
          ['今天', todayString()],
          ['明天', todayString(1)],
          ['下周一', nextMonday()],
          ['一周后', todayString(7)],
          ['两周后', todayString(14)],
        ];
        return (
          <div className="p-1">
            {quick.map(([label, v]) => (
              <button
                key={label}
                type="button"
                onClick={() => pick(v)}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-sm hover:bg-line-2"
              >
                {label}
                <span className="text-[12px] text-ink-3">{shortDate(v)}</span>
              </button>
            ))}
            <div className="mt-1 border-t border-line-2 px-2 pt-2 pb-1">
              <input
                type="date"
                defaultValue={value ?? ''}
                onChange={(e) => e.target.value && pick(e.target.value)}
                className="h-8 w-full rounded-md border border-line px-2 text-sm outline-none focus:border-primary-500"
              />
            </div>
            {value && (
              <button
                type="button"
                onClick={() => pick(null)}
                className="mt-1 w-full rounded-md px-2.5 py-1.5 text-left text-sm text-ink-3 hover:bg-line-2"
              >
                清除日期
              </button>
            )}
          </div>
        );
      }}
    </Popover>
  );
}
