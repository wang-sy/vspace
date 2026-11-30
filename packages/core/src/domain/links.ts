import type { NodeRef } from '../contracts/dto.ts';
import type { NodeType } from '../contracts/enums.ts';
import type { LinkInput, NodeRefInput } from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Ctx } from './context.ts';
import { invalid } from './errors.ts';
import { recordEvent, touch } from './journal.ts';
import { findNodeRefs, getNodeRef } from './refs.ts';

const LINKABLE: NodeType[] = ['idea', 'requirement', 'task'];

/** 关联是无向的：按 "类型:ID" 排序后存成一条。 */
function ordered(a: NodeRefInput, b: NodeRefInput) {
  return `${a.type}:${a.id}` <= `${b.type}:${b.id}` ? [a, b] : [b, a];
}

function check(input: LinkInput) {
  if (!LINKABLE.includes(input.a.type) || !LINKABLE.includes(input.b.type)) {
    throw invalid('关联只能建立在想法、需求、任务之间');
  }
  if (input.a.type === input.b.type && input.a.id === input.b.id) {
    throw invalid('不能关联到自己');
  }
}

export async function link(ctx: Ctx, input: LinkInput): Promise<void> {
  check(input);
  await ctx.db.$transaction(async (tx) => {
    const [a, b] = await Promise.all([getNodeRef(tx, input.a), getNodeRef(tx, input.b)]);
    const [first, second] = ordered(input.a, input.b);
    if (!first || !second) return;
    const key = { aType: first.type, aId: first.id, bType: second.type, bId: second.id };
    const existing = await tx.link.findUnique({ where: { aType_aId_bType_bId: key } });
    if (existing) return;
    await tx.link.create({ data: { ...key, createdById: ctx.actor.userId } });
    await recordEvent(tx, ctx.actor, a, { kind: 'linked', target: b });
    await recordEvent(tx, ctx.actor, b, { kind: 'linked', target: a });
    await touch(tx, a.type, a.id, undefined, ctx.actor);
    await touch(tx, b.type, b.id, undefined, ctx.actor);
  });
}

export async function unlink(ctx: Ctx, input: LinkInput): Promise<void> {
  check(input);
  await ctx.db.$transaction(async (tx) => {
    const [a, b] = await Promise.all([getNodeRef(tx, input.a), getNodeRef(tx, input.b)]);
    const [first, second] = ordered(input.a, input.b);
    if (!first || !second) return;
    const key = { aType: first.type, aId: first.id, bType: second.type, bId: second.id };
    const existing = await tx.link.findUnique({ where: { aType_aId_bType_bId: key } });
    if (!existing) return;
    await tx.link.delete({ where: { id: existing.id } });
    await recordEvent(tx, ctx.actor, a, { kind: 'unlinked', target: b });
    await recordEvent(tx, ctx.actor, b, { kind: 'unlinked', target: a });
  });
}

/** 某个节点关联的全部节点及其当前状态。 */
export async function linkedNodes(tx: Tx, node: NodeRefInput): Promise<NodeRef[]> {
  const rows = await tx.link.findMany({
    where: {
      OR: [
        { aType: node.type, aId: node.id },
        { bType: node.type, bId: node.id },
      ],
    },
    orderBy: { createdAt: 'asc' },
  });
  const others = rows.map((r) =>
    r.aType === node.type && r.aId === node.id
      ? { type: r.bType as NodeType, id: r.bId }
      : { type: r.aType as NodeType, id: r.aId },
  );
  const refs = await findNodeRefs(tx, others);
  return others.flatMap((o) => refs.get(`${o.type}:${o.id}`) ?? []);
}
