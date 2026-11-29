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
  fireEvent.click(screen.getByRole('button', { name: '仅决策' }));
  expect(screen.getByText('方案已定')).toBeTruthy();
  fireEvent.change(screen.getByPlaceholderText('记录进展、讨论、链接或决策…'), {
    target: { value: '新的进展' },
  });
  fireEvent.click(screen.getByRole('button', { name: '发表评论' }));
  await waitFor(() => expect(calls).toContain('POST /api/comments'));
});

it('系统动态默认折叠并显示可读的状态变化', async () => {
  mount(
    <CommentStream
      detail={{
        node: req,
        comments: [
          {
            id: 'event1',
            nodeId: 'r1',
            system: true,
            createdAt: '2026-11-29',
            payload: { field: 'status', oldValue: '待开始', newValue: '进行中', actor: 'system' },
          },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByText('展开 1 条动态'));
  expect(await screen.findByText(/系统 将状态从 待开始 改为 进行中/)).toBeTruthy();
  expect(screen.queryByText(/status:/)).toBeNull();
  expect(screen.queryByRole('button', { name: '回复' })).toBeNull();
});

it('首页无待办时显示整体空状态，进展使用可读动态且不可行内改状态', async () => {
  const { Dashboard } = await import('./pages/Dashboard');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () =>
        path === '/api/dashboard'
          ? {
              my: { awaitingReview: [], doing: [], blocked: [], comments: [] },
              team: {
                people: [],
                blocked: [req],
                upcoming: [],
                newRequirements: [req],
                decisions: [],
                topics: [],
                progress: [
                  {
                    id: 'e1',
                    nodeId: 'r1',
                    nodeKind: 'requirement',
                    system: true,
                    createdAt: '2026-11-29',
                    payload: {
                      field: 'status',
                      oldValue: '待开始',
                      newValue: '进行中',
                      actor: 'system',
                    },
                  },
                ],
              },
            }
          : path.startsWith('/api/requirement')
            ? [req]
            : [],
    })),
  );
  mount(<Dashboard />);
  expect(await screen.findByText('目前没有与你相关的待办或新评论。')).toBeTruthy();
  expect(await screen.findByText(/系统 将状态从 待开始 改为 进行中/)).toBeTruthy();
  expect(screen.queryByLabelText('未归类需求状态')).toBeNull();
});

it('已转需求的想法显示目标链接且不重复显示转换入口', async () => {
  const { Detail } = await import('./pages/Detail');
  const { Routes, Route } = await import('react-router-dom');
  const detail = {
    node: { id: 'i1', kind: 'idea', title: '新想法', status: '已转需求' },
    tasks: [],
    comments: [],
    related: [],
    tags: [],
    sourceNodes: [req],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () => (path === '/api/idea/i1' ? detail : []),
    })),
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/idea/i1']}>
        <Routes>
          <Route path="/:kind/:id" element={<Detail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('link', { name: '需求「未归类需求」' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '转成需求' })).toBeNull();
  expect(screen.queryByLabelText('类型')).toBeNull();
});
it('个人设置显示服务端值并可保存通知偏好', async () => {
  const { My } = await import('./pages/My');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method || 'GET'} ${path}`);
      return {
        ok: true,
        json: async () =>
          path === '/api/preferences'
            ? { timezone: 'Europe/London', notificationsEnabled: true }
            : path.startsWith('/api/my')
              ? {}
              : [],
      };
    }),
  );
  mount(<My />);
  await waitFor(() =>
    expect((screen.getByLabelText('时区') as HTMLInputElement).value).toBe('Europe/London'),
  );
  fireEvent.click(screen.getByLabelText('接收个人通知'));
  fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
  await waitFor(() => expect(calls).toContain('PATCH /api/preferences'));
});
it('相对时间提供可读文本和完整时间提示', async () => {
  const { RelativeTime } = await import('./components/RelativeTime');
  const value = new Date(Date.now() - 3 * 60_000).toISOString();
  mount(<RelativeTime value={value} />);
  const time = screen.getByText('3 分钟前');
  expect(time.getAttribute('dateTime')).toBe(value);
  expect(time.getAttribute('title')).toBeTruthy();
});
