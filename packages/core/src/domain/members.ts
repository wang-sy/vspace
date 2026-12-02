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
  for (const [duty, users] of Object.entries(changes)) for (const ref of users) {
    const user = await resolveUser(tx, ref);
    members.push({ user: user.id, duty: duty as MemberInput['duty'], role: existing.find((m) => m.userId === user.id && m.duty === duty)?.role });
  }
  return replaceMembers(tx, type, id, members);
}

export async function changeMember(ctx: Ctx, input: {
  node: { type: MemberNode; id: string }; user: string; duty: MemberInput['duty'];
  action: 'add' | 'remove' | 'update'; role?: string | null; newDuty?: MemberInput['duty'];
}) {
  const { recordEvent, touch } = await import('./journal.ts');
  const { notFound } = await import('./errors.ts');
  return ctx.db.$transaction(async (tx) => {
    const { type, id } = input.node;
    const node = type === 'task' ? await tx.task.findUnique({ where: { id } }) : await tx.requirement.findUnique({ where: { id } });
    if (!node) throw notFound(type === 'task' ? '任务' : '需求');
    const user = await resolveUser(tx, input.user);
    const rows = await tx.member.findMany({ where: { nodeType: type, nodeId: id } });
    const existing = rows.find((m) => m.userId === user.id && m.duty === input.duty);
    if (input.action === 'add' && existing) throw invalid('成员已存在');
    if (input.action !== 'add' && !existing) throw invalid('成员不存在');
    const duty = input.newDuty ?? input.duty;
    const role = input.role === undefined ? existing?.role ?? null : input.role?.trim() || null;
    memberInput.parse({ user: user.id, duty, role });
    if (type === 'requirement' && duty === 'reviewer' && input.action !== 'remove') throw invalid('需求不能设置验收人');
    if (input.action !== 'remove' && duty !== input.duty && rows.some((m) => m.userId === user.id && m.duty === duty)) throw invalid('成员已存在');
    const where = { nodeType_nodeId_userId_duty: { nodeType: type, nodeId: id, userId: user.id, duty: input.duty } };
    if (input.action === 'add') await tx.member.create({ data: { nodeType: type, nodeId: id, userId: user.id, duty, role } });
    else if (input.action === 'remove') await tx.member.delete({ where });
    else await tx.member.update({ where, data: { duty, role } });
    const after = await tx.member.findMany({ where: { nodeType: type, nodeId: id }, orderBy: [{ userId: 'asc' }, { duty: 'asc' }] });
    rows.sort((a, b) => a.userId.localeCompare(b.userId) || a.duty.localeCompare(b.duty));
    const users = await loadUsers(tx, [...rows.map((m) => m.userId), ...after.map((m) => m.userId)]);
    const label = (m: { userId: string; duty: string; role: string | null }) => ({ id: `${m.userId}:${m.duty}`, name: `${users(m.userId)?.name ?? m.userId} · ${m.duty === 'owner' ? (type === 'task' ? '执行人' : '负责人') : m.duty === 'reviewer' ? '验收人' : '关联人'}${m.role ? ` · ${m.role}` : ''}` });
    const diff = JSON.stringify(rows.map(label)) === JSON.stringify(after.map(label)) ? null : { from: rows.map(label), to: after.map(label) };
    if (diff) {
      await recordEvent(tx, ctx.actor, input.node, { kind: 'changed', changes: [{ field: 'members', ...diff }] });
      await touch(tx, type, id, undefined, ctx.actor);
    }
    return {
      ok: true, node: input.node,
      members: after.map(m => ({ user: users(m.userId), duty: m.duty, role: m.role })),
    };
  });
}
