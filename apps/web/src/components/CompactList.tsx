import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { FOLD_PAGE } from './fold-logic.ts';
import { pageBounds } from './Pagination.tsx';

type CompactListProps<T> = {
  items: T[];
  render: (item: T, index: number) => ReactNode;
  limit?: number;
};

export function CompactList<T>({ items, render, limit = 3 }: CompactListProps<T>) {
  const { id } = useParams();
  return (
    <div>
      <p className="mb-2 text-xs text-ink-3">共 {items.length} 条</p>
      <ul className="space-y-2">
        {items.slice(0, limit).map((item, index) => <li key={index}>{render(item, index)}</li>)}
      </ul>
      {items.length > limit && <CompactRemainder key={id} items={items} render={render} limit={limit} />}
    </div>
  );
}

function CompactRemainder<T>({ items, render, limit }: Required<CompactListProps<T>>) {
  const [requestedPage, setPage] = useState(0);
  const { page, pages, offset, start, end } = pageBounds(items.length - limit, FOLD_PAGE, requestedPage);
  const first = limit + offset;
  const buttonClass = 'min-h-10 rounded px-2 text-primary-600 focus-visible:outline-2 disabled:text-ink-3 disabled:opacity-50';
  return (
    <details className="group" onToggle={e => {
      const open = e.currentTarget.open;
      setPage(current => open ? Math.max(1, current) : 0);
    }}>
      <summary className="mt-2 min-h-10 cursor-pointer rounded py-2 text-sm text-primary-600 focus-visible:outline-2">
        <span className="group-open:hidden">{pages === 1 ? '展开全部' : `展开（每页 ${FOLD_PAGE} 条）`}</span>
        <span className="hidden group-open:inline">收起</span>
      </summary>
      {(requestedPage > 0 || pages === 1) && (
        <>
          <ul className="mt-2 space-y-2">
            {items.slice(first, limit + end).map((item, i) => <li key={first + i}>{render(item, first + i)}</li>)}
          </ul>
          {pages > 1 && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 text-sm">
              <button type="button" className={buttonClass} disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
              <span className="text-xs text-ink-3" aria-live="polite">第 {limit + start}–{limit + end} 条</span>
              <button type="button" className={buttonClass} disabled={page === pages} onClick={() => setPage(page + 1)}>下一页</button>
            </div>
          )}
        </>
      )}
    </details>
  );
}
