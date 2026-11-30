import { useId, useState, type ReactNode } from 'react';
import { visibleCount } from './fold-logic.ts';

function storageRead<T>(key: string, fallback: T): T {
  try { const value = sessionStorage.getItem(key); return value === null ? fallback : JSON.parse(value) as T; } catch { return fallback; }
}
export function useFoldState<T>(name: string, initial: T, stable = false): [T, (value: T | ((previous: T) => T)) => void] {
  const id = useId();
  const key = `vspace-fold:${location.pathname}:${name}:${stable ? "stable" : id}`;
  const [value, setValue] = useState<T>(() => storageRead(key, initial));
  return [value, update => setValue(previous => {
    const next = typeof update === 'function' ? (update as (value: T) => T)(previous) : update;
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* storage is optional */ }
    return next;
  })];
}
export function FoldList<T>({ items, pageSize, filtered = false, minimum = 0, storageName, render }: { items: T[]; pageSize: number; filtered?: boolean; minimum?: number; storageName?: string; render: (item: T) => ReactNode }) {
  const [limit, setLimit] = useFoldState(storageName ?? 'page', pageSize, !!storageName);
  const [filteredLimit, setFilteredLimit] = useFoldState(`filtered:${storageName ?? 'page'}:${location.search}`, pageSize, !!storageName);
  const { shown, remaining } = visibleCount(items.length, Math.max(minimum, filtered ? filteredLimit : limit));
  return <>{items.slice(0, shown).map(render)}{remaining > 0 && <button type="button" className="px-4 py-3 text-sm text-primary-600 hover:underline" onClick={() => filtered ? setFilteredLimit(n => n + pageSize) : setLimit(n => n + pageSize)}>显示更多（剩余 {remaining}）</button>}{(filtered ? filteredLimit : limit) > pageSize && <button type="button" className="px-4 py-3 text-sm text-primary-600 hover:underline" onClick={() => filtered ? setFilteredLimit(pageSize) : setLimit(pageSize)}>收起</button>}</>;
}
export function FoldStatusList<T extends { status: string }>({ items, pageSize, filtered = false, storageName, render }: { items: T[]; pageSize: number; filtered?: boolean; storageName?: string; render: (item: T) => ReactNode }) {
  const parentId = useId();
  const groupName = storageName ?? parentId;
  const [open, setOpen] = useFoldState(`closed:${groupName}`, false, !!storageName);
  const active = items.filter(i => !['done', 'cancelled'].includes(i.status));
  const ended = items.filter(i => ['done', 'cancelled'].includes(i.status));
  if (filtered || !ended.length || items.length <= pageSize) return <FoldList key={`${filtered}:${location.search}`} storageName={`filtered:${groupName}`} items={filtered ? items : [...active, ...ended]} pageSize={pageSize} filtered={filtered} render={render}/>;
  return <><FoldList storageName={`active:${groupName}`} items={active} pageSize={pageSize} render={render}/><button type="button" aria-expanded={open} className="px-4 py-3 text-sm text-ink-3" onClick={() => setOpen(!open)}>{open ? '▾ 收起已结束' : '▸ 已完成 / 已取消'}</button>{open && <FoldList storageName={`ended:${groupName}`} items={ended} pageSize={pageSize} render={render}/>}</>;
}
