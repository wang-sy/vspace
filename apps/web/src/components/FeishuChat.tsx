import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.ts';
import { Dialog } from './Dialog.tsx';
import { Button, Input, Segmented } from './ui.tsx';
import { toast } from './toast.tsx';

type Action = 'create' | 'bind' | 'unbind';

export function FeishuChat({ kind, id, chatId, name }: {
  kind: 'topics' | 'requirements' | 'tasks'; id: string; chatId: string | null; name: string;
}) {
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Action>('create');
  const [draft, setDraft] = useState('');
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.post<{ chatId: string | null; created: boolean; uninvitedCount: number; pendingCount: number; warning?: string }>(
      `/api/${kind}/${id}/chat`,
      action === 'create' ? { action } : { action: 'bind', chatId: action === 'unbind' ? null : draft.trim() },
    ),
    onSuccess: async result => {
      await cache.invalidateQueries();
      setOpen(false);
      const message = result.created ? '飞书群已创建并绑定' : action === 'create' ? '群成员已同步' : result.chatId ? '飞书群已绑定' : '已解除绑定';
      toast([message, result.uninvitedCount > 0 && `${result.uninvitedCount} 人未能确认入群`,
        result.pendingCount > 0 && `${result.pendingCount} 人待群主审批`, result.warning].filter(Boolean).join('，'));
    },
  });
  const show = () => {
    save.reset();
    setAction('create');
    setDraft('');
    setOpen(true);
  };
  const change = (next: Action) => {
    save.reset();
    setAction(next);
  };
  const createLabel = chatId ? '同步成员' : '创建群聊';
  const actionLabel = action === 'create' ? createLabel : action === 'unbind' ? '解除绑定' : chatId ? '更换绑定' : '绑定已有群';
  const valid = action !== 'bind' || (draft.trim().length > 0 && draft.trim() !== chatId);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chatId && <a
        className="inline-flex h-9 items-center rounded-control border border-line bg-white px-3.5 text-sm font-medium text-primary-700 hover:bg-canvas"
        href={'https://applink.feishu.cn/client/chat/open?openChatId=' + encodeURIComponent(chatId)}
        target="_blank" rel="noopener noreferrer"
      >打开飞书群</a>}
      <Button size="sm" variant={chatId ? 'ghost' : 'secondary'} onClick={show}>{chatId ? '管理群聊' : '关联飞书群'}</Button>
      <Dialog open={open} onClose={() => { if (!save.isPending) setOpen(false); }} title="飞书群聊" width={460}
        footer={<><Button disabled={save.isPending} onClick={() => setOpen(false)}>取消</Button>
          <Button variant={action === 'unbind' ? 'danger' : 'primary'} disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? '处理中…' : actionLabel}
          </Button></>}>
        <div className="space-y-4">
          <Segmented<Action> value={action} onChange={next => { if (!save.isPending) change(next); }} options={[
            { value: 'create', label: createLabel }, { value: 'bind', label: chatId ? '更换群聊' : '绑定已有群' },
            ...(chatId ? [{ value: 'unbind' as const, label: '解除绑定' }] : []),
          ]} />
          {action === 'create' && <p className="text-sm text-ink-2">{chatId
            ? `将「${name}」的相关成员加入当前飞书群。`
            : `VSpace 将为「${name}」创建飞书群，邀请相关成员，并把群绑定到这里。`}</p>}
          {action === 'bind' && <label className="block text-sm text-ink-2">
            先将 VSpace 机器人加入企业内部私有群，再粘贴群 ID 或打开群聊的链接。
            <Input className="mt-2" value={draft} disabled={save.isPending} onChange={e => setDraft(e.target.value)} maxLength={2048} placeholder="oc_… 或含 openChatId 的飞书链接" />
          </label>}
          {action === 'unbind' && <p className="text-sm text-ink-2">解除「{name}」与当前飞书群的绑定？群成员仍可在飞书中继续讨论。</p>}
          {save.isError && <p role="alert" className="text-sm text-danger">{errorMessage(save.error)}</p>}
        </div>
      </Dialog>
    </div>
  );
}
