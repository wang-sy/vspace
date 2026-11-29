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

it('创建时的初始字段动态合并为一条，评论操作收进菜单', async () => {
  const createdAt = '2026-11-29T10:00:00.000Z';
  mount(
    <CommentStream
      detail={{
        node: { ...req, createdAt, createdBy: 'u1' },
        comments: [
          {
            id: 'e1',
            nodeId: 'r1',
            nodeKind: 'requirement',
            system: true,
            createdAt,
            payload: { field: 'ownerId', oldValue: null, newValue: 'example:林夏', actor: 'u1' },
          },
          {
            id: 'e2',
            nodeId: 'r1',
            nodeKind: 'requirement',
            system: true,
            createdAt,
            payload: { field: 'topicId', oldValue: null, newValue: 'abc', actor: 'u1' },
          },
          {
            id: 'c1',
            nodeId: 'r1',
            nodeKind: 'requirement',
            authorId: 'u1',
            content: '讨论一下',
            createdAt,
            links: [],
          },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByText('展开 1 条动态'));
  expect(screen.getByText(/创建了需求/)).toBeTruthy();
  expect(screen.queryByText(/example:/)).toBeNull();
  expect(screen.getByLabelText('评论操作').closest('details')?.hasAttribute('open')).toBe(false);
});

it('参与人以姓名标签展示并可添加', async () => {
  const { Fields } = await import('./components/shared');
  const update = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () =>
        path === '/api/users'
          ? [
              { id: 'u1', name: '林夏' },
              { id: 'u2', name: '周舟' },
            ]
          : [],
    })),
  );
  mount(<Fields n={{ ...req, participantIds: ['u1'] }} update={update} />);
  expect(await screen.findByRole('button', { name: '林夏 ×' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('添加参与人'), { target: { value: 'u2' } });
  expect(update).toHaveBeenCalledWith({ participantIds: ['u1', 'u2'] });
});

it('飞书群输入完成后保存一次，避免逐字提交', async () => {
  const { Fields } = await import('./components/shared');
  const update = vi.fn();
  mount(<Fields n={{ ...req, participantIds: [] }} update={update} />);
  const input = screen.getByPlaceholderText('选填');
  fireEvent.change(input, { target: { value: 'group-123' } });
  expect(update).not.toHaveBeenCalled();
  fireEvent.blur(input);
  expect(update).toHaveBeenCalledWith({ chatId: 'group-123' });
  expect(update).toHaveBeenCalledTimes(1);
});

it('系统动态解析操作者和关联事项，提供可点击链接', async () => {
  const { SystemEvent } = await import('./components/SystemEvent');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () =>
        path === '/api/users'
          ? [{ id: 'example:林夏', name: '林夏' }]
          : path.startsWith('/api/requirement')
            ? [req]
            : [],
    })),
  );
  mount(
    <SystemEvent
      node={{ id: 'r1' }}
      event={{
        id: 'e1',
        nodeId: 'r1',
        createdAt: new Date().toISOString(),
        payload: { field: 'link', newValue: 'r1', actor: 'example:林夏' },
      }}
    />,
  );
  expect(await screen.findByRole('link', { name: '需求「未归类需求」' })).toBeTruthy();
  expect(screen.getByText(/林夏/)).toBeTruthy();
  expect(screen.queryByText(/example:/)).toBeNull();
});

it('阻塞动态显示当时记录的原因，而不是当前事项的原因', async () => {
  const { SystemEvent } = await import('./components/SystemEvent');
  mount(<SystemEvent node={{ id: 'r1', blockedReason: '新的原因' }} event={{
    id: 'block', nodeId: 'r1', createdAt: new Date().toISOString(),
    payload: { field: 'blocked', actor: 'system', newValue: true, reason: '等待测试账号' },
  }} />);
  expect(screen.getByText(/标记了阻塞：等待测试账号/)).toBeTruthy();
  expect(screen.queryByText(/新的原因/)).toBeNull();
});

it('Topic 状态使用中文，参与人字段不使用原生多选框', async () => {
  const { Status, Fields } = await import('./components/shared');
  mount(
    <>
      <Status n={{ kind: 'topic', status: 'active', archived: false }} />
      <Fields n={{ ...req, participantIds: [] }} update={vi.fn()} />
    </>,
  );
  expect(screen.getByText('进行中')).toBeTruthy();
  expect(screen.getByLabelText('添加参与人').hasAttribute('multiple')).toBe(false);
});

it('事项列表展示列头并支持标题排序', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () =>
        path.startsWith('/api/requirement')
          ? [
              { ...req, id: 'r2', title: '乙事项' },
              { ...req, title: '甲事项' },
            ]
          : [],
    })),
  );
  mount(<Pool globalTags={[]} />);
  await screen.findByText('乙事项');
  expect(screen.getByRole('button', { name: '标题' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '标题' }));
  const table = screen.getByRole('table', { name: '事项列表' });
  const links = Array.from(table.querySelectorAll('a')).map((item) => item.textContent);
  expect(links).toEqual(['甲事项', '乙事项']);
});

it('事项列表按负责人显示名称排序，包括任务执行人', async () => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => ({
    ok: true,
    json: async () => path.startsWith('/api/task')
      ? [{ ...task, id: 'a', title: '周舟的任务', assigneeId: '1' }, { ...task, id: 'b', title: '林夏的任务', assigneeId: '2' }]
      : path === '/api/users' ? [{ id: '1', name: '周舟' }, { id: '2', name: '林夏' }] : [],
  })));
  mount(<Pool globalTags={[]} />);
  fireEvent.click(screen.getByRole('button', { name: '零散任务' }));
  await screen.findByText('周舟的任务');
  fireEvent.click(screen.getByRole('button', { name: '负责人' }));
  const links = Array.from(screen.getByRole('table', { name: '事项列表' }).querySelectorAll('a'));
  expect(links.map((link) => link.textContent)).toEqual(['林夏的任务', '周舟的任务']);
});

it('明确标记的创建字段折叠，紧随创建的后续修改仍可见', async () => {
  const createdAt = '2026-11-29T10:00:00.000Z';
  mount(<CommentStream detail={{ node: { ...req, createdAt, createdBy: 'u1' }, comments: [
    { id: 'created', nodeId: 'r1', system: true, createdAt, payload: { field: 'created', actor: 'u1' } },
    { id: 'initial', nodeId: 'r1', system: true, createdAt, payload: { field: 'ownerId', actor: 'u1', initial: true, newValue: 'u1' } },
    { id: 'later', nodeId: 'r1', system: true, createdAt, payload: { field: 'priority', actor: 'u1', oldValue: null, newValue: 'P1' } },
  ] }} />);
  fireEvent.click(screen.getByText('展开 2 条动态'));
  expect(await screen.findByText(/创建了需求/)).toBeTruthy();
  expect(screen.getByText(/将优先级从 未设置 改为 P1/)).toBeTruthy();
});

it('头像使用姓名首字且同名颜色稳定', async () => {
  const { Avatar } = await import('./components/Avatar');
  const { container } = mount(<><Avatar name="林夏" /><Avatar name="林夏" /></>);
  const avatars = container.querySelectorAll('.avatar');
  expect(avatars[0].textContent).toBe('林');
  expect(avatars[0].getAttribute('style')).toBe(avatars[1].getAttribute('style'));
});


it('属性选择器支持搜索并选择成员', async () => {
  const { SearchSelect } = await import('./components/SearchSelect');
  const change = vi.fn();
  mount(<SearchSelect label="负责人" value="" options={[{value: '1', label: '林夏'}, {value: '2', label: '周舟'}]} onChange={change} />);
  fireEvent.click(screen.getByRole('button', {name: '负责人'}));
  fireEvent.change(screen.getByLabelText('搜索负责人'), { target: { value: '周' } });
  expect(screen.queryByText('林夏')).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: '周舟'}));
  expect(change).toHaveBeenCalledWith('2');
});

it('状态徽标展开菜单并提交选择', async () => {
  const { Status } = await import('./components/shared');
  mount(<Status n={req} />);
  fireEvent.click(screen.getByLabelText('未归类需求状态'));
  fireEvent.click(screen.getByRole('button', { name: '进行中' }));
  await waitFor(() => expect(calls).toContain('PATCH /api/requirement/r1'));
});
