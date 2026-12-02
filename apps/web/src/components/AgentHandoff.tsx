// 交接内容只在已加载的节点详情中生成。通知链接只需节点路径和 handoff 参数。
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { buildAgentHandoffPrompt, NODE_TYPE_LABELS, type NodeRef, type NodeType } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { Dialog } from './Dialog.tsx';
import { nodePath } from './feed.tsx';
import { toast } from './toast.tsx';
import { Button, Textarea } from './ui.tsx';

type HandoffNode = Pick<NodeRef, 'type' | 'id' | 'title'>;

const relatedContext: Record<NodeType, string> = {
  topic: '用 list_requirements 和 list_tasks 按 topicId 查询（includeClosed=true），再用 get_requirement、get_task 读取相关详情',
  requirement: 'get_requirement 的 includeComments=true 会一并返回需求及子任务的讨论和链接，再用 get_topic 读取所属 Topic、get_idea 读取来源想法',
  task: '沿任务详情返回的关联 ID，用 get_requirement 读取所属需求、get_topic 读取所属 Topic，再用 get_task 读取相关任务',
  idea: '用 get_requirement 读取想法转出的需求，再沿需求中的关联 ID 用 get_topic、get_task 读取所属 Topic 和子任务',
};

export function AgentHandoff(node: HandoffNode) {
  const location = useLocation();
  const navigate = useNavigate();
  // OAuth 发现文档中的 issuer 来自 PUBLIC_URL，与通知卡片使用同一站点地址。
  const workspace = useQuery({
    queryKey: ['workspace-issuer'],
    queryFn: () => api.get<{ issuer: string }>('/.well-known/oauth-authorization-server'),
    staleTime: Infinity,
    retry: false,
  });
  const prompt = () => {
    const path = nodePath({ type: node.type, id: encodeURIComponent(node.id) });
    const url = new URL(path, workspace.data?.issuer ?? window.location.origin).href;
    return buildAgentHandoffPrompt(node.type, node.id, node.title, url);
  };
  const open = new URLSearchParams(location.search).get('handoff') === 'agent';
  const [result, setResult] = useState<'ready' | 'copied' | 'manual'>('ready');
  const textField = useRef<HTMLTextAreaElement>(null);

  function showDialog(show: boolean) {
    const params = new URLSearchParams(location.search);
    if (show) params.set('handoff', 'agent');
    else params.delete('handoff');
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, preventScrollReset: true });
  }

  useEffect(() => {
    if (open && result === 'manual') {
      textField.current?.focus();
      textField.current?.select();
    }
  }, [open, result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt());
      if (open) setResult('copied');
      else toast('已复制，可粘贴给 Agent');
    } catch {
      setResult('manual');
      if (!open) showDialog(true);
    }
  }

  function close() {
    setResult('ready');
    showDialog(false);
  }

  return (
    <>
      <Button size="sm" icon="bot" disabled={workspace.isPending} onClick={() => void copy()}>复制给 Agent</Button>
      {open && (
        <Dialog open onClose={close} title="交给 Agent" footer={
          <>
            <Button onClick={close}>查看{NODE_TYPE_LABELS[node.type]}</Button>
            <Button variant="primary" disabled={workspace.isPending} onClick={() => void copy()}>复制交接说明</Button>
          </>
        }>
          <Textarea ref={textField} aria-label="交接说明" readOnly rows={6} value={prompt()} />
          <p role="status" className="mt-2 text-[13px] text-ink-2">
            {result === 'manual' ? '请选中上方文字复制，手机可长按文字。'
              : result === 'copied' ? '已复制，可粘贴给 Agent。'
              : '把这段话粘贴给有 VSpace 访问权限的 Agent。'}
          </p>
          <details className="mt-4 text-[13px] text-ink-2">
            <summary className="cursor-pointer">如何读取关联上下文</summary>
            <p className="mt-2">{relatedContext[node.type]}。</p>
            <p className="mt-1">旧版 CLI 可用 <code className="break-all">vspace call get_{node.type} &#39;{JSON.stringify({ id: node.id }).replaceAll("'", '\\u0027')}&#39;</code> 读取详情。</p>
            <p className="mt-1">调用 list_comments 和 get_history 时传入节点参数 <code className="break-all">{JSON.stringify({ node: { type: node.type, id: node.id } })}</code>。</p>
          </details>
        </Dialog>
      )}
    </>
  );
}
