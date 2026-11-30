// 基础界面元素。
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import { forwardRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { NodeType, Priority, TagRef, UserRef } from '@vspace/core/contracts';
import { PRIORITY_LABELS, statusLabel } from '@vspace/core/contracts';
import { Icon, type IconName } from './Icon.tsx';
import { fullTime, relativeTime } from '../lib/time.ts';
import { ApiError } from '../lib/api.ts';

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  icon?: IconName;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-control font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50',
        size === 'sm' ? 'h-9 px-3.5 text-sm' : 'h-11 px-[18px] text-sm',
        variant === 'primary' && 'bg-primary-600 text-white hover:bg-primary-700 active:bg-primary-800',
        variant === 'secondary' && 'border border-line bg-white text-ink hover:bg-canvas active:bg-line-2',
        variant === 'ghost' && 'text-ink-2 hover:bg-line-2 hover:text-ink active:bg-primary-100',
        variant === 'danger' && 'border border-red-200 bg-white text-danger hover:bg-danger-soft active:bg-red-100',
        className,
      )}
      {...rest}
    >
      {icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}
      {children}
    </button>
  );
});

export function IconButton({
  icon,
  label,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex h-9 w-9 items-center justify-center rounded-control text-ink-3 hover:bg-line-2 hover:text-ink',
        className,
      )}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cx(
        'h-11 w-full rounded-control border border-line bg-white px-3 text-sm outline-none placeholder:text-ink-3 hover:border-primary-300 focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger',
        className,
      )}
      {...rest}
    />
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return (
      <textarea
        ref={ref}
        className={cx(
          'w-full rounded-control border border-line bg-white px-3 py-3 text-sm leading-relaxed outline-none placeholder:text-ink-3 hover:border-primary-300 focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger',
          className,
        )}
        {...rest}
      />
    );
  },
);

const AVATAR_COLORS = ['#5841a8', '#5b6fb3', '#98602f', '#8a5aa8', '#365d9e', '#a65959', '#645b8f'];

export function Avatar({ user, size = 20 }: { user: UserRef | null; size?: number }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!user) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-ink-3/60"
        style={{ width: size, height: size }}
      />
    );
  }
  if (user.avatarUrl && user.avatarUrl !== failedUrl) {
    return (
      <img
        src={user.avatarUrl}
        onError={() => setFailedUrl(user.avatarUrl)}
        alt=""
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  // FNV-1a：按姓名取色，同一个人在各处颜色一致，不同人尽量错开
  let hash = 2166136261;
  for (const ch of user.name + user.id.slice(-4)) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-medium text-white"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, size * 0.45),
        background: AVATAR_COLORS[hash % AVATAR_COLORS.length],
      }}
    >
      {user.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function UserChip({ user, empty = '未指定' }: { user: UserRef | null; empty?: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Avatar user={user} size={18} />
      <span className={cx('truncate', !user && 'text-ink-3')}>{user ? user.name : empty}</span>
    </span>
  );
}

type Tone = 'gray' | 'blue' | 'amber' | 'green' | 'red' | 'violet' | 'rolling' | 'muted';

const TONE_DOT: Record<Tone, string> = {
  gray: 'bg-ink-3',
  blue: 'bg-info',
  amber: 'bg-warning',
  green: 'bg-success',
  red: 'bg-red-500',
  violet: 'bg-primary-600',
  rolling: 'bg-[#6d4ac8]',
  muted: 'bg-line',
};

const STATUS_TONES: Record<string, Tone> = {
  // 想法
  open: 'gray',
  discussing: 'blue',
  concluded: 'violet',
  converted: 'green',
  closed: 'muted',
  // 需求
  backlog: 'gray',
  planned: 'gray',
  in_progress: 'violet',
  reviewing: 'amber',
  ready: 'blue',
  rolling_out: 'rolling',
  done: 'green',
  paused: 'amber',
  cancelled: 'gray',
  // 任务
  todo: 'gray',
  to_review: 'amber',
};

export function statusTone(status: string): Tone {
  return STATUS_TONES[status] ?? 'gray';
}

export function StatusDot({ status }: { status: string }) {
  return <span className={cx('inline-block h-2 w-2 shrink-0 rounded-full', TONE_DOT[statusTone(status)])} />;
}

export function StatusBadge({ type, status }: { type: NodeType; status: string }) {
  const tone = statusTone(status);
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap',
        tone === 'muted' ? 'text-ink-3' : 'text-ink-2',
      )}
    >
      <StatusDot status={status} />
      {statusLabel(type, status)}
    </span>
  );
}

export function PriorityMark({ priority, showLow = false }: { priority: Priority; showLow?: boolean }) {
  if (!showLow && (priority === 'P2' || priority === 'P3')) return null;
  return (
    <span
      title={PRIORITY_LABELS[priority]}
      className={cx(
        'inline-flex h-[18px] shrink-0 items-center rounded px-1 text-[11px] leading-none font-semibold',
        priority === 'P0' && 'bg-danger-soft text-[#a82332]',
        priority === 'P1' && 'bg-warning-soft text-[#7c4900]',
        priority === 'P2' && 'bg-info-soft text-[#174a82]',
        priority === 'P3' && 'bg-line-2 text-ink-2',
      )}
    >
      {priority}
    </span>
  );
}

export function BlockedMark({ reason }: { reason?: string | null }) {
  return (
    <span
      title={reason ? `阻塞：${reason}` : '阻塞'}
      className="inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded bg-red-50 px-1 text-[11px] leading-none font-medium text-red-600"
    >
      阻塞
    </span>
  );
}

export function TagChip({ tag, onRemove }: { tag: TagRef; onRemove?: () => void }) {
  return (
    <span className="inline-flex h-[20px] max-w-full items-center gap-1 rounded bg-line-2 pr-1 pl-1.5 text-[12px] text-ink-2">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tag.color ?? '#9aa3ad' }} />
      <Link to={`/tags/${tag.id}`} className="truncate hover:text-primary-600" onClick={(e) => e.stopPropagation()}>
        {tag.name}
      </Link>
      {onRemove && (
        <button
          type="button"
          aria-label={`移除标签 ${tag.name}`}
          title={`移除标签 ${tag.name}`}
          className="text-ink-3 hover:text-ink"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <Icon name="x" size={12} />
        </button>
      )}
    </span>
  );
}

export function Time({ iso, className }: { iso: string; className?: string }) {
  return (
    <time dateTime={iso} title={fullTime(iso)} className={cx('whitespace-nowrap', className)}>
      {relativeTime(iso)}
    </time>
  );
}

export function EmptyState({
  icon = 'inbox',
  title,
  hint,
  action,
  compact,
}: {
  icon?: IconName;
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cx('flex flex-col items-center text-center', compact ? 'py-6' : 'py-14')}>
      {!compact && (
        <span className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-50 text-primary-700">
          <Icon name={icon} size={20} />
        </span>
      )}
      <div className={cx('text-ink-2', compact ? 'text-[13px]' : 'text-sm font-medium')}>{title}</div>
      {hint && <div className="mt-1 max-w-sm text-[13px] text-ink-3">{hint}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Loading({ label = '加载中…' }: { label?: string }) {
  return <div role="status" className="flex flex-col items-center gap-3 py-14 text-sm text-ink-3"><span aria-hidden="true" className="h-2 w-32 animate-pulse rounded-full bg-line-2" />{label}</div>;
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : '加载失败';
  return (
    <EmptyState
      icon="alert"
      title={error instanceof ApiError && error.status === 403 ? '没有访问权限' : '没能加载出来'}
      hint={message}
      action={onRetry && <Button onClick={onRetry}>重试</Button>}
    />
  );
}

export function Section({
  title,
  count,
  action,
  children,
  className,
}: {
  title: ReactNode;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx('mb-8', className)}>
      <div className="mb-2 flex min-h-7 items-center gap-2">
        <h2 className="text-base font-semibold text-ink">{title}</h2>
        {count !== undefined && <span className="text-[12px] text-ink-3">{count}</span>}
        <div className="ml-auto flex items-center gap-1">{action}</div>
      </div>
      {children}
    </section>
  );
}

export function PageHeader({
  title,
  meta,
  actions,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="mb-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-[1_1_12rem]">
          <h1 className="text-[22px] leading-[30px] font-semibold break-words">{title}</h1>
          {meta && <div className="mt-1 text-[13px] text-ink-3">{meta}</div>}
        </div>
        {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div role="tablist" className="mb-5 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={value === tab.value}
          tabIndex={value === tab.value ? 0 : -1}
          onKeyDown={(e) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            const index = tabs.findIndex((item) => item.value === value);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            onChange(tabs[next]!.value);
            (e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next])?.focus();
          }}
          onClick={() => onChange(tab.value)}
          className={cx(
            '-mb-px flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm whitespace-nowrap',
            value === tab.value
              ? 'border-primary-600 font-medium text-primary-700'
              : 'border-transparent text-ink-3 hover:text-ink-2',
          )}
        >
          {tab.label}
          {tab.count !== undefined && tab.count > 0 && <span className="text-[12px] text-ink-3">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-control bg-line-2 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.label}
          onClick={() => onChange(o.value)}
          className={cx(
            'inline-flex h-8 items-center gap-1 rounded-lg px-3 text-sm',
            value === o.value ? 'bg-white text-ink shadow-sm' : 'text-ink-3 hover:text-ink-2',
          )}
        >
          {o.icon && <Icon name={o.icon} size={14} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
}) {
  return <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className={cx('inline-flex h-8 items-center rounded-full border px-3 text-[13px] transition-colors', checked ? 'border-primary-300 bg-primary-50 text-primary-700' : 'border-line bg-white text-ink-2 hover:bg-canvas')}>{label}</button>;

}

/** 详情页右侧属性栏的一行。 */
export function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-start gap-3 py-0.5">
      <div className="w-[72px] shrink-0 pt-1.5 text-[13px] text-ink-3">{label}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
