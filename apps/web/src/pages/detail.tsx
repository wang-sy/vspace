import { CompactList } from '../components/CompactList.tsx';
// 详情页共用部件：可编辑标题、描述、阻塞、状态历史、关联、面包屑。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { NodeRef, StatusPeriod } from '@vspace/core/contracts';
import { REQUIREMENT_STATUS_LABELS, TASK_STATUS_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { duration, fullTime, relativeTime } from '../lib/time.ts';
import { useReasonDialog } from '../components/Dialog.tsx';
import { NodeLink } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { Button, StatusDot, Textarea } from '../components/ui.tsx';

export function Breadcrumb({ items, action }: { items: { label: string; to?: string }[]; action: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <nav className="flex min-w-0 flex-wrap items-center gap-1 text-[13px] text-ink-3">
        {items.map((it, i) => (
          <span key={i} className="flex min-w-0 items-center gap-1">
            {i > 0 && <Icon name="chevronRight" size={12} />}
            {it.to ? (
              <Link to={it.to} className="truncate hover:text-ink">
                {it.label}
              </Link>
            ) : (
              <span className="truncate">{it.label}</span>
            )}
          </span>
        ))}
      </nav>
      {action}
    </div>
  );
}

export function EditableTitle({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [text]);
  const commit = () => {
    const v = text.trim();
    if (!v) setText(value);
    else if (v !== value) onSave(v);
  };
  return (
    <textarea
      ref={ref}
      rows={1}
      value={text}
      aria-label="标题"
      onChange={(e) => setText(e.target.value.replace(/\n/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
        if (e.key === 'Escape') {
          setText(value);
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      className="-mx-1.5 w-[calc(100%+12px)] resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-xl leading-snug font-semibold outline-none hover:border-line focus:border-primary-500"
    />
  );
}

export function TextBlock({
  value,
  onSave,
  placeholder,
  emptyText,
  rows = 6,
}: {
  value: string;
  onSave: (v: string) => void;
  placeholder?: string;
  emptyText: string;
  rows?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => {
    if (!editing) setText(value);
  }, [value, editing]);
  if (editing) {
    return (
      <div>
        <Textarea autoFocus rows={rows} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
        <div className="mt-2 flex justify-end gap-2">
          <Button size="sm" onClick={() => setEditing(false)}>
            取消
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              if (text !== value) onSave(text);
              setEditing(false);
            }}
          >
            保存
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="group relative">
      {value.trim() ? (
        <div onDoubleClick={() => setEditing(true)}>
          <Markdown text={value} />
        </div>
      ) : (
        <button type="button" onClick={() => setEditing(true)} className="w-full rounded-md border border-dashed border-line px-3 py-3 text-left text-sm text-ink-3 hover:border-primary-500 hover:text-primary-600">
          {emptyText}
        </button>
      )}
      {value.trim() && (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="absolute -top-1 right-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-line-2 hover:text-ink focus:opacity-100"
        >
          <Icon name="edit" size={12} /> 编辑
        </button>
      )}
    </div>
  );
}

/** 阻塞提示条与切换按钮。 */
export function useBlockControl(blocked: boolean, onChange: (patch: { blocked: boolean; blockedReason?: string }) => void) {
  const [ask, dialog] = useReasonDialog();
  const toggle = () => {
    if (blocked) onChange({ blocked: false });
    else
      ask({
        title: '标记为阻塞',
        label: '卡在哪里？需要谁帮忙？',
        placeholder: '例如：等待支付渠道开通测试账号',
        required: true,
        confirm: '标记阻塞',
        onSubmit: (reason) => onChange({ blocked: true, blockedReason: reason }),
      });
  };
  return { toggle, dialog };
}

export function BlockedBanner({ reason, at, onClear }: { reason: string | null; at: string | null; onClear: () => void }) {
  return (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
      <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <span className="font-medium">阻塞中</span>
        {at && <span className="ml-2 text-[12px] text-red-700/80">{relativeTime(at)}</span>}
        {reason && <div className="mt-0.5 break-words whitespace-pre-wrap">{reason}</div>}
      </div>
      <button type="button" onClick={onClear} className="shrink-0 rounded px-2 py-0.5 text-[13px] hover:bg-red-100">
        解除
      </button>
    </div>
  );
}

export function StatusHistory({ items, kind }: { items: StatusPeriod[]; kind: 'requirement' | 'task' }) {
  const labels: Record<string, string> = kind === 'requirement' ? REQUIREMENT_STATUS_LABELS : TASK_STATUS_LABELS;
  if (items.length === 0) return <div className="text-[13px] text-ink-3">暂无记录</div>;
  return <CompactList items={items} render={p => <div className="flex items-center gap-2 text-[13px]"><StatusDot status={p.status}/><span className="w-14 shrink-0 text-ink-2">{labels[p.status] ?? p.status}</span><span className="truncate text-ink-3" title={fullTime(p.enteredAt)}>{p.durationSeconds === null ? `${relativeTime(p.enteredAt)}进入，当前状态` : `停留 ${duration(p.durationSeconds)}`}</span></div>}/>;
}

export function LinkedNodes({ self, links }: { self: { type: string; id: string }; links: NodeRef[] }) {
  const unlink = useAction((target: NodeRef) =>
    api.post('/api/links/remove', { a: { type: self.type, id: self.id }, b: { type: target.type, id: target.id } }),
  );
  if (links.length === 0) return null;
  return (
    <ul className="space-y-1">
      {links.map((l) => (
        <li key={`${l.type}:${l.id}`} className="group flex items-center gap-2 text-sm">
          <NodeLink node={l} className="min-w-0 flex-1 truncate" />
          <button
            type="button"
            aria-label="取消关联"
            title="取消关联"
            onClick={() => unlink.mutate(l)}
            className="rounded p-0.5 text-ink-3 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-line-2 hover:text-ink"
          >
            <Icon name="x" size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 详情页布局：桌面端属性在右侧；手机上属性紧跟标题，正文在后。 */
export function DetailLayout({ header, main, side }: { header: ReactNode; main: ReactNode; side: ReactNode }) {
  return (
    <div className="flex items-start gap-10">
      <div className="min-w-0 flex-1">
        {header}
        <div className="mb-6 lg:hidden">{side}</div>
        {main}
      </div>
      <aside className="sticky top-6 hidden w-72 shrink-0 lg:block">{side}</aside>
    </div>
  );
}

export function SideBlock({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="border-b border-line py-3 first:pt-0 last:border-b-0">
      {title && <div className="mb-2 text-[12px] font-medium text-ink-3">{title}</div>}
      {children}
    </div>
  );
}
