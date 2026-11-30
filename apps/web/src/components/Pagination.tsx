import { Fragment, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';

// App 搜索实测 96 个需求、274 个任务；跨来源汇总后根据新分布重新校准。
export const SEARCH_REQUIREMENT_PAGE_SIZE = 10;
export const SEARCH_TASK_PAGE_SIZE = 20;
export const DETAIL_TASK_PAGE_THRESHOLD = 20;

export function pageBounds(total: number, pageSize: number, requested: number) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(pages, Number.isFinite(requested) ? Math.floor(requested) : 1));
  const offset = (page - 1) * pageSize;
  return { page, pages, offset, start: total ? offset + 1 : 0, end: Math.min(total, offset + pageSize) };
}

export function PaginatedList<T extends { id: string }>({ items, pageSize, label, pageParam, render, groupBy }: {
  items: T[]; pageSize: number; label: string; pageParam: string; render: (item: T) => ReactNode; groupBy?: (item: T) => string;
}) {
  const [params, setParams] = useSearchParams();
  const { page, pages, offset, start, end } = pageBounds(items.length, pageSize, Number(params.get(pageParam) || 1));
  const go = (next: number) => setParams(previous => {
    const updated = new URLSearchParams(previous);
    if (next === 1) updated.delete(pageParam); else updated.set(pageParam, String(next));
    return updated;
  });
  const button = 'h-10 min-w-10 rounded border border-line text-primary-600 disabled:opacity-35';
  return <>
    <p className="px-4 pt-3 text-sm text-ink-3">{label} · 共 {items.length} · 第 {start}–{end} 条</p>
    {items.slice(offset, offset + pageSize).map((item, i, pageItems) => <Fragment key={item.id}>{groupBy && (i === 0 || groupBy(item) !== groupBy(pageItems[i - 1]!)) && <h3 className="bg-primary-50 px-4 py-2 text-xs font-medium text-primary-700">{groupBy(item)}</h3>}{render(item)}</Fragment>)}
    {pages > 1 && <nav aria-label={`${label}分页`} className="flex items-center justify-center gap-1 px-2 py-3">
      <button className={button} aria-label={`${label}首页`} disabled={page === 1} onClick={() => go(1)}>«</button>
      <button className={button} aria-label={`${label}上一页`} disabled={page === 1} onClick={() => go(page - 1)}>‹</button>
      <select aria-label={`${label}页码`} className="h-10 min-w-24 rounded border border-line bg-white px-2 text-sm text-primary-600" value={page} onChange={event => go(Number(event.target.value))}>
        {Array.from({ length: pages }, (_, i) => <option key={i + 1} value={i + 1}>第 {i + 1}/{pages} 页</option>)}
      </select>
      <button className={button} aria-label={`${label}下一页`} disabled={page === pages} onClick={() => go(page + 1)}>›</button>
      <button className={button} aria-label={`${label}末页`} disabled={page === pages} onClick={() => go(pages)}>»</button>
    </nav>}
  </>;
}
