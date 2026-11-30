import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { MemberRef } from '@vspace/core/contracts';
import { ProgressMembers } from '../src/pages/overview.tsx';

function member(id: string, duty: MemberRef['duty'], avatarUrl: string | null = null): MemberRef {
  return { user: { id, name: id, avatarUrl }, duty, role: null };
}

afterEach(() => vi.unstubAllGlobals());

it('prioritizes owners, deduplicates people with multiple duties, and caps the preview at three faces', () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const members = [
    member('甲', 'member', '/甲.webp'), member('乙', 'member', '/乙.webp'),
    member('丙', 'member', '/丙.webp'), member('丁', 'owner', '/丁.webp'), member('丁', 'member', '/丁.webp'),
  ];
  const html = renderToStaticMarkup(createElement(ProgressMembers, { members }));
  expect(html.match(/<img /g)).toHaveLength(3);
  expect(html).toContain('查看全部 4 位成员');
  expect(html).toContain('负责人 丁');
  expect(html).toContain('src="/丁.webp"');
  expect(html).not.toContain('src="/丙.webp"');
});

it('labels people by their actual duty and handles missing owners and photos', () => {
  const single = renderToStaticMarkup(createElement(ProgressMembers, { members: [member('陈', 'member')] }));
  expect(single).toContain('关联人 陈');
  expect(single).not.toContain('<img');
  expect(single).not.toContain('负责人 陈');
  expect(renderToStaticMarkup(createElement(ProgressMembers, { members: [] }))).toContain('未指定负责人');
});
