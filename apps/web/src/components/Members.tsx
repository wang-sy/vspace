import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MEMBER_ROLES, type MemberRef } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useUsers } from '../lib/hooks.ts';
import { Avatar } from './ui.tsx';

type Duty = MemberRef['duty'];
export function Members({ type, value, onChange }: { type: 'requirement' | 'task'; value: MemberRef[]; onChange: (members: MemberRef[]) => void }) {
  const users = useUsers();
  const roles = useQuery({ queryKey: ['member-roles'], queryFn: () => api.get<string[]>('/api/member-roles') });
  const [userId, setUserId] = useState('');
  const [duty, setDuty] = useState<Duty>('owner');
  const [role, setRole] = useState('');
  const duties: Duty[] = type === 'task' ? ['owner', 'reviewer', 'member'] : ['owner', 'member'];
  const label = (d: Duty) => d === 'owner' ? (type === 'task' ? '执行人' : '负责人') : d === 'reviewer' ? '验收人' : '关联人';
  const suggestions = [...new Set([...MEMBER_ROLES, ...(roles.data ?? [])])];
  return <div className="space-y-3 text-sm">
    {duties.map((d) => <div key={d}><div className="mb-1 text-xs text-ink-3">{label(d)}</div>
      {value.filter((m) => m.duty === d).map((m) => <div key={`${m.user.id}:${m.duty}`} className="mb-1 flex items-center gap-2">
        <Avatar user={m.user} size={20} /><span>{m.user.name}</span>
        <select aria-label={`${m.user.name}的职责`} value={m.duty} onChange={(e) => { const next = e.target.value as Duty; if (!value.some((x) => x.user.id === m.user.id && x.duty === next)) onChange(value.map((x) => x === m ? { ...x, duty: next } : x)); }} className="rounded border border-line">{duties.map((dutyOption) => <option key={dutyOption} value={dutyOption}>{label(dutyOption)}</option>)}</select>
        <input aria-label={`${m.user.name}的角色`} className="min-w-0 flex-1 rounded border border-line px-1" list="member-role-options" maxLength={20} defaultValue={m.role ?? ''} onBlur={(e) => onChange(value.map((x) => x === m ? { ...x, role: e.target.value.trim() || null } : x))} />
        <button type="button" onClick={() => onChange(value.filter((x) => x !== m))}>移除</button>
      </div>)}
    </div>)}
    <datalist id="member-role-options">{suggestions.map((r) => <option key={r} value={r} />)}</datalist>
    <div className="flex flex-wrap gap-1">
      <select aria-label="选择成员" value={userId} onChange={(e) => setUserId(e.target.value)} className="rounded border border-line p-1"><option value="">选择成员</option>{users.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      <select aria-label="选择职责" value={duty} onChange={(e) => setDuty(e.target.value as Duty)} className="rounded border border-line p-1">{duties.map((d) => <option key={d} value={d}>{label(d)}</option>)}</select>
      <input aria-label="角色" placeholder="角色（可选）" list="member-role-options" maxLength={20} value={role} onChange={(e) => setRole(e.target.value)} className="w-28 rounded border border-line p-1" />
      <button type="button" disabled={!userId || value.some((m) => m.user.id === userId && m.duty === duty)} onClick={() => { const user = users.data?.find((u) => u.id === userId); if (user) onChange([...value, { user, duty, role: role.trim() || null }]); setUserId(''); setRole(''); }} className="rounded border border-line px-2 disabled:opacity-40">添加</button>
    </div>
  </div>;
}
export function MemberAvatars({ members }: { members: MemberRef[] }) {
  return <span className="flex -space-x-1">{members.filter((m) => m.duty === 'owner').map((m) => <span key={m.user.id} title={`${m.user.name}${m.role ? ` · ${m.role}` : ''}`}><Avatar user={m.user} size={22} /></span>)}</span>;
}
export const memberPayload = (members: MemberRef[]) => members.map((m) => ({ user: m.user.id, duty: m.duty, role: m.role }));
