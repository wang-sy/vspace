// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Pool, CommentStream } from './main';
const req = {
  id: 'r1',
  kind: 'requirement',
  title: '未归类需求',
  status: '待排期',
  priority: 'P1',
};
const task = { id: 't1', kind: 'task', title: '零散任务', status: '待开始', priority: 'P2' };
let calls: string[] = [];
beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method || 'GET'} ${path}`);
      let result: unknown = [];
      if (path.startsWith('/api/requirement')) result = [req];
      if (path.startsWith('/api/task')) result = [task];
      if (path === '/api/comments' && init?.method === 'POST') result = { id: 'c2' };
      return { ok: true, json: async () => result };
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function mount(element: React.ReactElement) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{element}</MemoryRouter>
    </QueryClientProvider>,
  );
}
it('需求池默认展示未归类并切换零散任务', async () => {
  mount(<Pool globalTags={[]} />);
  expect(await screen.findByText('未归类需求')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '零散任务' }));
  expect(await screen.findByText('零散任务', { selector: 'a' })).toBeTruthy();
  expect(calls.some((x) => x.includes('/api/task'))).toBe(true);
});
it('需求池可切换看板并按状态分列', async () => {
  mount(<Pool globalTags={[]} />);
  await screen.findByText('未归类需求');
  fireEvent.click(screen.getByRole('button', { name: '看板视图' }));
  expect(screen.getByText('未归类需求')).toBeTruthy();
  expect(screen.getByText('待排期', { selector: 'b' })).toBeTruthy();
});
it('批量操作仅在选择事项后显示', async () => {
  mount(<Pool globalTags={[]} />);
  await screen.findByText('未归类需求');
  expect(screen.queryByLabelText('批量归入 Topic')).toBeNull();
  fireEvent.click(screen.getByLabelText('选择未归类需求'));
  expect(screen.getByLabelText('批量归入 Topic')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('选择未归类需求'));
  expect(screen.queryByLabelText('批量归入 Topic')).toBeNull();
});
it('评论流支持只看决策与提交评论', async () => {
  const detail = {
    node: req,
    comments: [
      {
        id: 'c1',
        nodeId: 'r1',
        nodeKind: 'requirement',
        authorId: 'u1',
        content: '方案已定',
        decision: true,
        links: [],
        createdAt: '2026-11-29',
        decisionBy: [],
      },
    ],
  };
  mount(<CommentStream detail={detail} />);
  fireEvent.click(screen.getByLabelText('只看决策'));
  expect(screen.getByText('方案已定')).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText('记录进展、讨论、链接或决策…'), {
    target: { value: '新的进展' },
  });
  fireEvent.click(screen.getByRole('button', { name: '发表评论' }));
  await waitFor(() => expect(calls).toContain('POST /api/comments'));
});
