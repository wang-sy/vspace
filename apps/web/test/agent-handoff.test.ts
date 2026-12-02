import { createElement, Fragment, type ReactNode } from 'react';
import type * as ReactDom from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { buildAgentHandoffPrompt, NODE_TYPE_LABELS, type NodeType } from '@vspace/core/contracts';
import { AgentHandoff } from '../src/components/AgentHandoff.tsx';

vi.mock('react-dom', async (original) => ({
  ...await original<typeof ReactDom>(),
  createPortal: (children: ReactNode) => children,
}));
afterEach(() => vi.unstubAllGlobals());

const paths = { topic: 'topics', requirement: 'requirements', task: 'tasks', idea: 'ideas' } as const;
const origin = 'https://workspace.example';
const title = '核对发版记录';
const id = 'record-42';

function render(type: NodeType, query: string) {
  const client = new QueryClient();
  client.setQueryData(['workspace-issuer'], { issuer: origin });
  vi.stubGlobal('document', { body: {} });
  const page = createElement(MemoryRouter, { initialEntries: [`/${paths[type]}/${id}${query}`] },
    createElement(AgentHandoff, { type, id, title }));
  try {
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, page));
  } finally {
    client.clear();
  }
}

it.each(Object.keys(paths) as NodeType[])('渲染 %s 的通知交接，使用与卡片相同的只读说明和原节点 URL', type => {
  const url = `${origin}/${paths[type]}/${id}`;
  const text = buildAgentHandoffPrompt(type, id, title, url);
  expect(text).toContain(`${NODE_TYPE_LABELS[type]}「${title}」`);
  if (type === 'requirement') {
    expect(text).toContain(`vspace show req ${id} --include-comments`);
    expect(text).toContain('get_requirement（includeComments=true）');
  } else {
    expect(text).toContain(`vspace show ${type} ${id}`);
    expect(text).not.toContain('--include-comments');
    expect(text).toContain('list_comments');
  }
  expect(text).toContain('get_history');
  const html = render(type, '?handoff=agent&tab=activity#c-123');
  expect(html).toContain('role="dialog"');
  expect(html).toContain(`查看${NODE_TYPE_LABELS[type]}`);
  expect(html).toContain('复制交接说明');
  expect(html).toContain(renderToStaticMarkup(createElement(Fragment, null, text)));
  expect(html).not.toContain('handoff=');
  expect(html).not.toContain('#c-123');
});

it('原详情只有直接复制入口，其他查询参数不会打开交接弹窗', () => {
  const html = render('task', '?tab=activity&handoff=other');
  expect(html).toContain('复制给 Agent');
  expect(html).not.toContain('role="dialog"');
});

it('含引号的 ID 保持为一个 CLI 参数', () => {
  const id = "record'42";
  const text = buildAgentHandoffPrompt('task', id, title, origin + '/tasks/record');
  expect(text).toContain("vspace show task 'record'\\''42'");
});
