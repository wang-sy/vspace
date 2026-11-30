import { useState } from 'react';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { Button } from './ui.tsx';
import { Dialog } from './Dialog.tsx';

export function useFinishRequirements() {
  const [pending, setPending] = useState<{ ids: string[]; open: number } | null>(null);
  const action = useAction((input: { ids: string[]; openTasks: 'done' | 'cancel' | 'keep' }) => api.post('/api/requirements/finish', input));
  const finish = (ids: string[], open: number) => {
    if (open) setPending({ ids, open });
    else action.mutate({ ids, openTasks: 'keep' });
  };
  const submit = (openTasks: 'done' | 'cancel') => {
    if (pending) action.mutate({ ids: pending.ids, openTasks }, { onSuccess: () => setPending(null) });
  };
  const dialog = <Dialog open={!!pending} onClose={() => setPending(null)} title="完成需求" footer={<><Button onClick={() => setPending(null)}>先不完成需求</Button><Button disabled={action.isPending} onClick={() => submit('cancel')}>一并取消</Button><Button variant="primary" disabled={action.isPending} onClick={() => submit('done')}>一并标记完成</Button></>}><p>还有 {pending?.open ?? 0} 个任务未完成</p></Dialog>;
  return { finish, dialog };
}
