import { memberInput, type MemberInput } from '../contracts/inputs.ts';
import type { MemberRef } from '../contracts/dto.ts';
import type { Tx } from '../db.ts';
import type { Ctx } from './context.ts';
import { invalid } from './errors.ts';
import { resolveUser } from './refs.ts';
import { loadUsers } from './views.ts';

type MemberNode = 'requirement' | 'task';

export async function replaceMembers(tx: Tx, type: MemberNode, id: string, inputs: MemberInput[]) {
  const next = new Map<string, { nodeType: string; nodeId: string; userId: string; duty: string; role: string | null }>();
  for (const raw of inputs) {
    const item = memberInput.parse(raw);
    if (type === 'requirement' && item.duty === 'reviewer') throw invalid('需求不能设置验收人');
    const user = await resolveUser(tx, item.user);
    const key = `${user.id}:${item.duty}`;
    if (next.has(key)) throw invalid('同一个人不能重复设置相同职责');
    next.set(key, { nodeType: type, nodeId: id, userId: user.id, duty: item.duty, role: item.role?.trim() || null });
  }
  const before = await tx.member.findMany({ where: { nodeType: type, nodeId: id }, orderBy: [{ userId: 'asc' }, { duty: 'asc' }] });
  const after = [...next.values()].sort((a, b) => a.userId.localeCompare(b.userId) || a.duty.localeCompare(b.duty));
  if (JSON.stringify(before.map(({ userId, duty, role }) => ({ userId, duty, role }))) === JSON.stringify(after.map(({ userId, duty, role }) => ({ userId, duty, role })))) return null;
  await tx.member.deleteMany({ where: { nodeType: type, nodeId: id } });
  if (after.length) await tx.member.createMany({ data: after });
  const user = await loadUsers(tx, [...before.map((m) => m.userId), ...after.map((m) => m.userId)]);
  const label = (m: { userId: string; duty: string; role: string | null }) => ({ id: `${m.userId}:${m.duty}`, name: `${user(m.userId)?.name ?? m.userId} · ${m.duty === 'owner' ? (type === 'task' ? '执行人' : '负责人') : m.duty === 'reviewer' ? '验收人' : '关联人'}${m.role ? ` · ${m.role}` : ''}` });
  return { from: before.map(label), to: after.map(label) };
}

export async function loadMembers(tx: Tx, type: MemberNode, ids: string[]) {
  const rows = await tx.member.findMany({ where: { nodeType: type, nodeId: { in: ids } }, orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }, { duty: 'asc' }] });
  const user = await loadUsers(tx, rows.map((m) => m.userId));
  const byNode = new Map<string, MemberRef[]>();
  for (const row of rows) {
    const person = user(row.userId);
    if (!person) continue;
    const list = byNode.get(row.nodeId) ?? [];
    list.push({ user: person, duty: row.duty as MemberRef['duty'], role: row.role });
    byNode.set(row.nodeId, list);
  }
  return (id: string) => byNode.get(id) ?? [];
}

export async function legacyMembers(tx: Tx, type: MemberNode, id: string, changes: Partial<Record<'owner' | 'reviewer' | 'member', string[]>>) {
  const existing = await tx.member.findMany({ where: { nodeType: type, nodeId: id } });
  const members: MemberInput[] = existing.filter((m) => changes[m.duty as keyof typeof changes] === undefined).map((m) => ({ user: m.userId, duty: m.duty as MemberInput['duty'], role: m.role }));
  for (const [duty, users] of Object.entries(changes)) for (const user of users) members.push({ user, duty: duty as MemberInput['duty'] });
  return replaceMembers(tx, type, id, members);
}

export async function changeMember(ctx: Ctx, input: {
  node: { type: MemberNode; id: string }; user: string; duty: MemberInput['duty'];
  action: 'add' | 'remove' | 'update'; role?: string | null; newDuty?: MemberInput['duty'];
}) {
  const { recordEvent, touch } = await import('./journal.ts');
  const { notFound } = await import('./errors.ts');
  await ctx.db.$transaction(async (tx) => {
    const { type, id } = input.node;
    const node = type === 'task' ? await tx.task.findUnique({ where: { id } }) : await tx.requirement.findUnique({ where: { id } });
    if (!node) throw notFound(type === 'task' ? '任务' : '需求');
    const user = await resolveUser(tx, input.user);
    const rows = await tx.member.findMany({ where: { nodeType: type, nodeId: id } });
    const existing = rows.find((m) => m.userId === user.id && m.duty === input.duty);
    if (input.action === 'add' && existing) throw invalid('成员已存在');
    if (input.action !== 'add' && !existing) throw invalid('成员不存在');
    const members: MemberInput[] = rows.filter((m) => m !== existing).map((m) => ({ user: m.userId, duty: m.duty as MemberInput['duty'], role: m.role }));
    if (input.action !== 'remove') members.push({ user: user.id, duty: input.newDuty ?? input.duty, role: input.role === undefined ? existing?.role : input.role });
    const diff = await replaceMembers(tx, type, id, members);
    if (diff) {
      await recordEvent(tx, ctx.actor, input.node, { kind: 'changed', changes: [{ field: 'members', ...diff }] });
      await touch(tx, type, id);
    }
  });
}
