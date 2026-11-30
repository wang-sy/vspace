import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MEMBER_ROLES, type MemberRef } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useUsers } from '../lib/hooks.ts';
import { SelectControl } from './Picker.tsx';
import { Avatar } from './ui.tsx';

type Duty = MemberRef['duty'];
type Kind = 'requirement' | 'task';
export const dutyLabel = (type: Kind, duty: Duty) => duty === 'owner' ? (type === 'task' ? '执行人' : '负责人') : duty === 'reviewer' ? '验收人' : '关联人';
const field = 'min-w-0 rounded-md border border-line bg-white px-2 py-1 text-xs text-ink-2 outline-none focus:border-ink-3';

export function Members({ type, value, onChange, create = false }: { type: Kind; value: MemberRef[]; onChange: (members: MemberRef[]) => void | Promise<unknown>; create?: boolean }) {
  const users = useUsers();
  const roles = useQuery({ queryKey: ['member-roles'], queryFn: () => api.get<string[]>('/api/member-roles') });
  const roleId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<MemberRef[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [userId, setUserId] = useState('');
  const [duty, setDuty] = useState<Duty>('owner');
  const [role, setRole] = useState('');
  const [saving, setSaving] = useState(false);
  const duties: Duty[] = type === 'task' ? ['owner', 'reviewer', 'member'] : ['owner', 'member'];
  const current = create ? value : editing ? draft : value;
  const change = (members: MemberRef[]) => { if (create) void onChange(members); else setDraft(members); };
  const suggestions = [...new Set([...MEMBER_ROLES, ...(roles.data ?? []), ...current.map((m) => m.role).filter((r): r is string => !!r)])];
  const active = create || editing;
  const selectedUser = users.data?.find((u) => u.id === userId);
  const save = async () => {
    setSaving(true);
    try { await onChange(draft); setEditing(false); setAdding(false); } catch { /* useAction reports the error; keep the draft. */ } finally { setSaving(false); }
  };
  return <div className="min-w-0 text-sm">
    <div className="mb-2 flex items-center justify-between">
      <span className="text-[12px] font-medium text-ink-3">{create ? '' : '成员'}</span>
      {!create && !editing && <button type="button" onClick={() => { setDraft(value.map((m) => ({ ...m }))); setEditing(true); }} className="text-xs text-ink-3 hover:text-ink">编辑</button>}
    </div>
    <div className="space-y-3">
      {duties.map((d) => {
        const group = current.filter((m) => m.duty === d);
        const collapsed = !active && current.length > 8 && d === 'member' && !expanded;
        return <div key={d}>
          <div className="mb-1 text-xs text-ink-3">{dutyLabel(type, d)} <span className="text-ink-3/70">{group.length}</span></div>
          {!collapsed && group.map((m) => <div key={`${m.user.id}:${m.duty}`} className="flex min-w-0 items-center gap-2 py-1">
            <Avatar user={m.user} size={22} /><span className="min-w-0 truncate text-ink-2">{m.user.name}</span>
            {!active && m.role && <span className="max-w-32 truncate rounded-full bg-canvas px-2 py-0.5 text-[11px] text-ink-3">{m.role}</span>}
            {active && <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
              <SelectControl label={`${m.user.name}的职责`} value={m.duty} onChange={(value) => { const next = value as Duty; if (!current.some((x) => x.user.id === m.user.id && x.duty === next)) change(current.map((x) => x === m ? { ...x, duty: next } : x)); }} options={duties.map(value => ({ value, label: dutyLabel(type, value) }))} />
              <input aria-label={`${m.user.name}的角色`} placeholder="角色" className={`${field} w-20`} list={roleId} maxLength={20} value={m.role ?? ''} onChange={(e) => change(current.map((x) => x === m ? { ...x, role: e.target.value || null } : x))} />
              <button type="button" aria-label={`移除${m.user.name}`} onClick={() => change(current.filter((x) => x !== m))} className="px-1 text-xs text-ink-3 hover:text-red-600">移除</button>
            </div>}
          </div>)}
          {collapsed && <button type="button" onClick={() => setExpanded(true)} className="py-1 text-xs text-ink-3 hover:text-ink">展开全部 {current.length} 人</button>}
          {!collapsed && !group.length && <div className="py-0.5 text-xs text-ink-3/70">暂无</div>}
        </div>;
      })}
    </div>
    {active && <>
      <datalist id={roleId}>{suggestions.map((r) => <option key={r} value={r} />)}</datalist>
      {!adding ? <button type="button" onClick={() => setAdding(true)} className="mt-3 text-xs text-ink-3 hover:text-ink">＋ 添加成员</button> : <div className="mt-3 space-y-2 rounded-lg border border-line bg-canvas p-2">
        <div className="text-xs font-medium text-ink-2">添加成员</div>
        {selectedUser ? <div className="flex items-center gap-2 text-xs"><Avatar user={selectedUser} size={20} />{selectedUser.name}<button type="button" onClick={() => { setUserId(''); setSearch(''); }} className="ml-auto text-ink-3">更换</button></div> : <div><input aria-label="搜索成员" placeholder="搜索成员" value={search} onChange={(e) => setSearch(e.target.value)} className={`${field} w-full`} /><div className="mt-1 max-h-28 overflow-auto rounded-md bg-white">{users.data?.filter((u) => u.name.toLowerCase().includes(search.toLowerCase())).map((u) => <button key={u.id} type="button" onClick={() => setUserId(u.id)} className="flex w-full items-center gap-2 px-2 py-1 text-left text-xs hover:bg-canvas"><Avatar user={u} size={20} />{u.name}</button>)}</div></div>}
        <div className="flex flex-wrap gap-1"><SelectControl label="选择职责" value={duty} onChange={(v) => setDuty(v as Duty)} options={duties.map(value => ({ value, label: dutyLabel(type, value) }))} /><input aria-label="角色" placeholder="角色（可选）" list={roleId} maxLength={20} value={role} onChange={(e) => setRole(e.target.value)} className={`${field} w-28`} /><button type="button" disabled={!selectedUser || current.some((m) => m.user.id === userId && m.duty === duty)} onClick={() => { if (selectedUser) change([...current, { user: selectedUser, duty, role: role.trim() || null }]); setUserId(''); setSearch(''); setRole(''); }} className="rounded-md bg-ink px-2 py-1 text-xs text-white disabled:opacity-40">添加</button></div>
        <button type="button" onClick={() => setAdding(false)} className="text-xs text-ink-3">收起</button>
      </div>}
      {!create && <div className="mt-3 flex gap-2"><button type="button" disabled={saving} onClick={() => void save()} className="rounded-md bg-ink px-3 py-1 text-xs text-white disabled:opacity-40">{saving ? '保存中…' : '保存'}</button><button type="button" disabled={saving} onClick={() => { setEditing(false); setAdding(false); }} className="rounded-md border border-line px-3 py-1 text-xs text-ink-3">取消</button></div>}
    </>}
  </div>;
}
export function MemberAvatars({ members, includeParticipants = false }: { members: MemberRef[]; includeParticipants?: boolean }) {
  const people = includeParticipants ? members : members.filter((m) => m.duty === 'owner');
  const label = (m: MemberRef) => m.role ? `${m.user.name} · ${m.role}` : m.user.name;
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1">
      {people.slice(0, 3).map((m) => (
        <span key={m.user.id} title={label(m)} className="inline-flex rounded-full ring-1 ring-white">
          <Avatar user={m.user} size={22} />
        </span>
      ))}
      {people.length > 3 && (
        <span title={people.slice(3).map(label).join('、')} className="relative flex h-[22px] min-w-[22px] items-center justify-center rounded-full border border-white bg-canvas px-1 text-[10px] text-ink-3">
          +{people.length - 3}
        </span>
      )}
    </span>
  );
}
export const memberPayload = (members: MemberRef[]) => members.map((m) => ({ user: m.user.id, duty: m.duty, role: m.role?.trim() || null }));
