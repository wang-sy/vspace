// 交接内容只在已加载的节点详情中生成。通知链接只需节点路径和 handoff 参数。
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { buildAgentHandoffPrompt, NODE_TYPE_LABELS, type NodeRef } from '@vspace/core/contracts';
import { useMe } from '../lib/hooks.ts';
import { Dialog } from './Dialog.tsx';
import { nodePath } from './feed.tsx';
import { toast } from './toast.tsx';
import { Button, Textarea } from './ui.tsx';

type HandoffNode = Pick<NodeRef, 'type' | 'id' | 'title'>;

export function AgentHandoff(node: HandoffNode) {
  const location = useLocation();
  const navigate = useNavigate();
  const me = useMe();
  const prompt = () => {
    const path = nodePath({ type: node.type, id: encodeURIComponent(node.id) });
    const url = new URL(path, me.data?.publicUrl ?? window.location.origin).href;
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
      <Button size="sm" icon="bot" disabled={me.isPending} onClick={() => void copy()}>复制给 Agent</Button>
      {open && (
        <Dialog open onClose={close} title="交给 Agent" footer={
          <>
            <Button onClick={close}>查看{NODE_TYPE_LABELS[node.type]}</Button>
            <Button variant="primary" disabled={me.isPending} onClick={() => void copy()}>复制交接说明</Button>
          </>
        }>
          {result === 'manual' && <Textarea ref={textField} aria-label="交接说明" readOnly rows={6} value={prompt()} />}
          <p role="status" className="mt-2 text-[13px] text-ink-2">
            {result === 'manual' ? '请选中上方文字复制，手机可长按文字。'
              : result === 'copied' ? '已复制，可粘贴给 Agent。'
              : `复制后粘贴给 Agent，让它梳理「${node.title}」的进展和待办。`}
          </p>
        </Dialog>
      )}
    </>
  );
}
