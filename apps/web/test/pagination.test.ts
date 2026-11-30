import { describe, expect, it } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Link } from 'react-router-dom';
import { PaginatedList, pageBounds } from '../src/components/Pagination.tsx';
import { Row } from '../src/components/rows.tsx';

const items = Array.from({ length: 45 }, (_, i) => ({ id: String(i + 1) }));
function render(page: string, list = items) {
  return renderToStaticMarkup(h(MemoryRouter, { initialEntries: [`/search?q=App&taskPage=${page}`] }, h(PaginatedList, { items: list, pageSize: 20, label: '任务', pageParam: 'taskPage', render: item => h('span', { 'data-item': item.id }, item.id) })));
}
describe('pagination', () => {
  it('renders only the requested page and exposes range and navigation', () => {
    const html = render('2');
    expect(html).toContain('第 21–40 条');
    expect(html.match(/data-item=/g)).toHaveLength(20);
    expect(html).toContain('data-item="21"');
    expect(html).not.toContain('data-item="1"');
    expect(html).toContain('任务末页');
    expect(html).toContain('任务页码');
  });
  it('clamps invalid pages and renders the last remainder', () => {
    expect(pageBounds(45, 20, 999)).toMatchObject({ page: 3, start: 41, end: 45 });
    expect(render('999').match(/data-item=/g)).toHaveLength(5);
    expect(pageBounds(0, 20, NaN)).toMatchObject({ page: 1, start: 0, end: 0 });
  });
  it('does not show controls for a single page', () => {
    expect(render('1', items.slice(0, 4))).not.toContain('任务分页');
  });
  it('marks the main row while retaining the nested parent link', () => {
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(Row, { to: '/tasks/123', children: h(Link, { to: '/requirements/456' }, '父项') })));
    expect(html).toContain('role="link"');
    expect(html).toContain('data-row-href="/tasks/123"');
    expect(html).toContain('href="/requirements/456"');
    expect(html).toContain('tabindex="0"');
  });
});
