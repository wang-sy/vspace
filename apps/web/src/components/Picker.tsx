// 弹出层与可搜索选择器。桌面端贴着触发按钮弹出，手机上从底部弹出。
import type { ReactNode } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon.tsx';
import { cx } from './ui.tsx';

function useIsMobile() {
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 640px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const on = () => setMobile(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return mobile;
}

export function Popover({
  button,
  buttonClassName,
  buttonTitle,
  disabled,
  width = 260,
  align = 'start',
  mobileSheet = true,
  children,
  onOpenChange,
}: {
  button: ReactNode;
  buttonClassName?: string;
  buttonTitle?: string;
  disabled?: boolean;
  width?: number;
  align?: 'start' | 'end';
  mobileSheet?: boolean;
  children: (close: () => void) => ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenState] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const mobile = useIsMobile();
  const showSheet = mobile && mobileSheet;

  const setOpen = useCallback(
    (v: boolean) => {
      setOpenState(v);
      onOpenChange?.(v);
    },
    [onOpenChange],
  );
  const close = useCallback(() => setOpen(false), [setOpen]);

  useLayoutEffect(() => {
    if (!open || showSheet || !anchor.current) return;
    const place = () => {
      const rect = anchor.current!.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = align === 'end' ? rect.right - width : rect.left;
      left = Math.max(8, Math.min(left, vw - width - 8));
      const below = vh - rect.bottom - 12;
      const above = rect.top - 12;
      if (below >= 240 || below >= above) setPos({ top: rect.bottom + 4, left, maxHeight: Math.min(420, below) });
      else setPos({ bottom: vh - rect.top + 4, left, maxHeight: Math.min(420, above) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, showSheet, width, align]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panel.current?.contains(t) || anchor.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        anchor.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, close]);

  return (
    <>
      <button
        ref={anchor}
        type="button"
        title={buttonTitle}
        aria-expanded={open}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setOpen(!open);
        }}
        className={cx(buttonClassName ?? 'inline-flex items-center', disabled && 'cursor-default')}
      >
        {button}
      </button>
      {open &&
        createPortal(
          showSheet ? (
            <div
              className="fixed inset-0 z-50 flex flex-col justify-end bg-black/30"
              onClick={(e) => {
                e.stopPropagation();
                close();
              }}
            >
              <div
                ref={panel}
                onClick={(e) => e.stopPropagation()}
                className="max-h-[75vh] overflow-hidden rounded-t-xl bg-white pb-[env(safe-area-inset-bottom)] shadow-xl"
              >
                <div className="mx-auto mt-2 mb-1 h-1 w-9 rounded-full bg-line" />
                {children(close)}
              </div>
            </div>
          ) : (
            pos && (
              <div
                ref={panel}
                onClick={(e) => e.stopPropagation()}
                className="fixed z-50 flex flex-col overflow-hidden rounded-lg border border-line bg-white shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
                style={{ ...pos, width }}
              >
                {children(close)}
              </div>
            )
          ),
          document.body,
        )}
    </>
  );
}

export interface PickerOption {
  value: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  keywords?: string;
}

/** 选项列表 + 搜索框。single 模式选中即关闭；multiple 模式可连续勾选。 */
export function PickerPanel({
  options,
  selected,
  multiple,
  onPick,
  onCreate,
  createLabel = (q: string) => `新建「${q}」`,
  placeholder = '搜索…',
  clearLabel,
  onClear,
  close,
  searchable,
  emptyText = '没有匹配的选项',
}: {
  options: PickerOption[];
  selected: string[];
  multiple?: boolean;
  onPick: (value: string) => void;
  onCreate?: (query: string) => void;
  createLabel?: (q: string) => string;
  placeholder?: string;
  clearLabel?: string;
  onClear?: () => void;
  close: () => void;
  searchable?: boolean;
  emptyText?: string;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const showSearch = searchable ?? (options.length > 7 || !!onCreate);

  useEffect(() => {
    if (showSearch) input.current?.focus({ preventScroll: true });
  }, [showSearch]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      q
        ? options.filter((o) => `${o.label} ${o.keywords ?? ''} ${o.hint ?? ''}`.toLowerCase().includes(q))
        : options,
    [options, q],
  );
  const canCreate = !!onCreate && !!q && !options.some((o) => o.label.toLowerCase() === q);
  type Row = { kind: 'clear' } | { kind: 'option'; option: PickerOption } | { kind: 'create' };
  const rows: Row[] = [
    ...(onClear && clearLabel && !q ? [{ kind: 'clear' } as Row] : []),
    ...filtered.map((option) => ({ kind: 'option', option }) as Row),
    ...(canCreate ? [{ kind: 'create' } as Row] : []),
  ];
  const activeIndex = Math.min(active, Math.max(0, rows.length - 1));

  const choose = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === 'clear') {
      onClear?.();
      close();
    } else if (row.kind === 'create') {
      onCreate?.(query.trim());
      setQuery('');
      if (!multiple) close();
    } else {
      onPick(row.option.value);
      if (!multiple) close();
    }
  };

  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  return (
    <div
      className="flex min-h-0 flex-col"
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setActive((activeIndex + 1) % Math.max(1, rows.length));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setActive((activeIndex - 1 + rows.length) % Math.max(1, rows.length));
        } else if (e.key === 'Enter') {
          e.preventDefault();
          choose(rows[activeIndex]);
        }
      }}
    >
      {showSearch && (
        <div className="border-b border-line-2 p-1.5">
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            placeholder={placeholder}
            className="h-8 w-full rounded-md bg-canvas px-2.5 text-sm outline-none placeholder:text-ink-3"
          />
        </div>
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-1" tabIndex={showSearch ? -1 : 0}>
        {rows.length === 0 && <div className="px-3 py-4 text-center text-[13px] text-ink-3">{emptyText}</div>}
        {rows.map((row, i) => {
          const isActive = i === activeIndex;
          const base = cx(
            'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm',
            isActive ? 'bg-line-2' : 'hover:bg-line-2',
          );
          if (row.kind === 'clear')
            return (
              <button key="__clear" data-index={i} type="button" className={cx(base, 'text-ink-3')} onMouseEnter={() => setActive(i)} onClick={() => choose(row)}>
                <span className="w-4" />
                {clearLabel}
              </button>
            );
          if (row.kind === 'create')
            return (
              <button key="__create" data-index={i} type="button" className={cx(base, 'text-primary-600')} onMouseEnter={() => setActive(i)} onClick={() => choose(row)}>
                <Icon name="plus" size={14} className="w-4" />
                <span className="truncate">{createLabel(query.trim())}</span>
              </button>
            );
          const isSelected = selected.includes(row.option.value);
          return (
            <button
              key={row.option.value}
              data-index={i}
              type="button"
              className={base}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(row)}
            >
              <span className="flex w-4 shrink-0 justify-center text-primary-600">
                {isSelected && <Icon name="check" size={14} />}
              </span>
              {row.option.icon}
              <span className="min-w-0 flex-1 truncate">{row.option.label}</span>
              {row.option.hint && <span className="shrink-0 text-[12px] text-ink-3">{row.option.hint}</span>}
            </button>
          );
        })}
      </div>
      {multiple && (
        <div className="flex justify-end border-t border-line-2 p-1.5">
          <button type="button" onClick={close} className="h-7 rounded-md px-3 text-[13px] text-ink-2 hover:bg-line-2">
            完成
          </button>
        </div>
      )}
    </div>
  );
}

/** 一个触发按钮 + 选择面板。 */
export function Picker({
  button,
  buttonClassName,
  buttonTitle,
  disabled,
  width,
  align,
  ...panel
}: {
  button: ReactNode;
  buttonClassName?: string;
  buttonTitle?: string;
  disabled?: boolean;
  width?: number;
  align?: 'start' | 'end';
} & Omit<Parameters<typeof PickerPanel>[0], 'close'>) {
  return (
    <Popover
      button={button}
      buttonClassName={buttonClassName}
      buttonTitle={buttonTitle}
      disabled={disabled}
      width={width}
      align={align}
    >
      {(close) => <PickerPanel {...panel} close={close} />}
    </Popover>
  );
}

/** 属性值按钮的统一外观：看起来像文字，悬停时出现底色。 */
export const fieldButton =
  'inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 -mx-1.5 text-left text-sm hover:bg-line-2 disabled:hover:bg-transparent';

/** 筛选按钮外观。 */
export const filterButton =
  'inline-flex h-8 items-center gap-2 rounded-control border border-line bg-white px-3 text-sm text-ink-2 hover:bg-canvas active:bg-line-2 disabled:cursor-not-allowed disabled:opacity-50';

export function SelectControl({ label, value, options, onChange, className }: { label: string; value: string; options: PickerOption[]; onChange: (value: string) => void; className?: string }) {
  return <Picker button={<><span className="truncate">{options.find(o => o.value === value)?.label ?? label}</span><span aria-hidden="true">⌄</span></>} buttonTitle={label} buttonClassName={cx(filterButton, className)} options={options} selected={[value]} onPick={onChange} />;
}
