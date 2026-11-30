import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompactList } from '../src/components/CompactList.tsx';
it('shows three entries with native expandable and collapsible remainder', () => {
  const html = renderToStaticMarkup(createElement(CompactList<string>, {items:['一','二','三','四'], render:item => item}));
  expect(html).toContain('共 4 条');
  expect(html).toContain('<details');
  expect(html).toContain('展开全部');
  expect(html).toContain('收起');
  expect(html.indexOf('三')).toBeLessThan(html.indexOf('<details'));
  expect(html.indexOf('四')).toBeGreaterThan(html.indexOf('<details'));
});
it('does not render a disclosure control for at most three items', () => {
  const html = renderToStaticMarkup(createElement(CompactList<string>, {items:['一','二','三'], render:item => item}));
  expect(html).toContain('共 3 条');
  expect(html).not.toContain('<details');
});

it('only renders the preview of a large closed list and advertises the bounded page size', () => {
  const rendered: number[] = [];
  const items = Array.from({ length: 408 }, (_, i) => i + 1);
  const html = renderToStaticMarkup(createElement(CompactList<number>, {
    items,
    render: (item, index) => {
      expect(index).toBe(item - 1);
      rendered.push(item);
      return item;
    },
  }));
  expect(rendered).toEqual([1, 2, 3]);
  expect(html).toContain('共 408 条');
  expect(html).toContain('每页 10 条');
  expect(html).not.toContain('展开全部');
});
