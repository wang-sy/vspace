import { Popover } from './Picker.tsx';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';

export function UndatedBadge({ id }: { id: string }) {
  const update = useAction((dueDate: string) => api.patch(`/api/requirements/${id}`, { dueDate }));
  return <Popover button="未定结束" buttonTitle="设置预期结束日期" buttonClassName="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-ink-3 hover:bg-slate-200" width={210}>{close => <label className="block p-3 text-xs text-ink-2">预期结束日期<input aria-label="预期结束日期" type="date" className="mt-2 w-full rounded border border-line p-2" onChange={e => { if (e.target.value) { update.mutate(e.target.value); close(); } }}/></label>}</Popover>;
}
