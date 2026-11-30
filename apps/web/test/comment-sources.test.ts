import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { Comment } from '@vspace/core/contracts';
import { CommentStream } from '../src/components/Comments.tsx';
import { ActivityFeed } from '../src/components/feed.tsx';

const path = '/requirements/req';
function comment(id: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id, node: { type: 'requirement', id: 'req', title: '需求', status: null },
    parentId: null, kind: 'user', restrictedSource: true, author: null, actor: null,
    via: 'agent', clientName: null, body: '历史来源 · 来源受限', event: null, links: [],
    resolved: false, retracted: false, edited: false, createdAt: '2026-11-30T03:00:00Z',
    replies: [], hasNewReplies: false, ...overrides,
  };
}

function renderDiscussion(items: Comment[], hash = '') {
  vi.stubGlobal('location', new URL(path + hash, 'http://localhost'));
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  const client = new QueryClient();
  client.setQueryData(['comments', 'requirement', 'req'], items);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, { initialEntries: [path + hash] },
      createElement(CommentStream, { type: 'requirement', id: 'req' }))));
}
afterEach(() => vi.unstubAllGlobals());

it('summarizes a whole import once, preserves source anchors and keeps the first discussion page usable', () => {
  const imported = Array.from({ length: 12 }, (_, i) => comment('source' + i));
  const visible = comment('ordinary', { restrictedSource: false, body: '真实讨论' });
  const html = renderDiscussion([...imported, visible], '#c-source11');
  expect(html).toContain('12 条历史导入记录');
  expect(html).toContain('id="c-source11"');
  expect(html).toContain('真实讨论');
  expect(html).toContain('作者未知');
  expect(html).not.toMatch(/已删除用户|显示更多/);
});

it('keeps real replies in their original restricted thread and opens a targeted resolved reply', () => {
  const reply = comment('reply', { parentId: 'root', restrictedSource: false, body: '可见回复' });
  const root = comment('root', { resolved: true, replies: [comment('hidden', { parentId: 'root' }), reply] });
  const html = renderDiscussion([root], '#c-reply');
  expect(html).toContain('2 条历史导入记录');
  expect(html).toContain('id="c-root"');
  expect(html).toContain('id="c-reply"');
  expect(html).toContain('可见回复');
  expect(html).not.toContain('已删除用户');
});

it('summarizes restricted replies under a public comment and retains an ordinary comment with the same placeholder text', () => {
  const root = comment('root', { restrictedSource: false, replies: [comment('child', { parentId: 'root' })] });
  const html = renderDiscussion([root], '#c-child');
  expect(html).toContain('历史来源 · 来源受限');
  expect(html).toContain('1 条历史导入记录');
  expect(html).toContain('id="c-child"');
});

it('keeps ordinary feed entries visible after a batch of historical system and user records', () => {
  vi.stubGlobal('location', new URL('http://localhost/topics/sample'));
  const items = Array.from({ length: 12 }, (_, i) => comment(String(i), { kind: i % 2 ? 'user' : 'system' }));
  items.push(comment('public', { restrictedSource: false, body: '可见动态' }));
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ActivityFeed, { items })));
  expect(html).toContain('12 条历史导入记录');
  expect(html).toContain('可见动态');
  expect(html).not.toMatch(/已删除用户|显示更多/);
});
