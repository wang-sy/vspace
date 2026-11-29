// 把输入里的引用（用户、Topic、标签、节点）解析成数据库记录。
import type { Tag } from '@prisma/client';
import type { NodeRef } from '../contracts/dto.ts';
import type { NodeType } from '../contracts/enums.ts';
import type { NodeRefInput } from '../contracts/inputs.ts';
import type { Tx } from '../db.ts';
import type { Actor } from './context.ts';
import { invalid, notFound } from './errors.ts';

export interface Named {
  id: string;
  name: string;
}

/** 用户引用可以是 ID，也可以是团队内唯一的名字（方便 Agent 直接写人名）。 */
export async function resolveUser(tx: Tx, ref: string): Promise<Named> {
  const byId = await tx.user.findUnique({ where: { id: ref }, select: { id: true, name: true } });
  if (byId) return byId;
  const byName = await tx.user.findMany({ where: { name: ref }, select: { id: true, name: true } });
  if (byName.length === 1 && byName[0]) return byName[0];
  if (byName.length > 1) throw invalid(`有多个叫"${ref}"的用户，请改用用户 ID`);
  throw invalid(`找不到用户"${ref}"`);
}

export async function resolveOptionalUser(
  tx: Tx,
  ref: string | null | undefined,
): Promise<Named | null> {
  return ref ? resolveUser(tx, ref) : null;
}

/** 读取已存的用户 ID 对应的 {id, name}，用于在变更记录里保存名字快照。 */
export async function namedUser(tx: Tx, id: string | null): Promise<Named | null> {
  if (!id) return null;
  return tx.user.findUnique({ where: { id }, select: { id: true, name: true } });
}

export async function namedUsers(tx: Tx, ids: string[]): Promise<Named[]> {
  const users = await tx.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  return ids.flatMap((id) => users.filter((u) => u.id === id));
}

export async function namedTopic(tx: Tx, id: string | null): Promise<Named | null> {
  if (!id) return null;
  return tx.topic.findUnique({ where: { id }, select: { id: true, name: true } });
}

/** Topic 引用可以是 ID，也可以是未归档 Topic 的名称。 */
export async function resolveTopic(tx: Tx, ref: string): Promise<Named> {
  const byId = await tx.topic.findUnique({ where: { id: ref }, select: { id: true, name: true } });
  if (byId) return byId;
  const byName = await tx.topic.findMany({
    where: { name: ref, archived: false },
    select: { id: true, name: true },
  });
  if (byName.length === 1 && byName[0]) return byName[0];
  throw invalid(`找不到 Topic"${ref}"`);
}

export async function resolveOptionalTopic(
  tx: Tx,
  ref: string | null | undefined,
): Promise<Named | null> {
  return ref ? resolveTopic(tx, ref) : null;
}

/** 按名称或 ID 找标签；合并过的标签自动指向合并目标。 */
export async function findTag(tx: Tx, ref: string): Promise<Tag | null> {
  let tag =
    (await tx.tag.findUnique({ where: { id: ref } })) ??
    (await tx.tag.findUnique({ where: { name: ref.trim() } }));
  for (let hops = 0; tag?.mergedIntoId && hops < 10; hops += 1) {
    tag = await tx.tag.findUnique({ where: { id: tag.mergedIntoId } });
  }
  return tag;
}

/** 打标签时用：已有的复用，不存在的直接新建并记录。 */
export async function resolveTagsForWrite(tx: Tx, actor: Actor, names: string[]): Promise<Tag[]> {
  const tags = new Map<string, Tag>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    let tag = await findTag(tx, name);
    if (!tag) {
      tag = await tx.tag.create({ data: { name, createdById: actor.userId } });
      await tx.tagEvent.create({
        data: { tagId: tag.id, kind: 'created', data: JSON.stringify({ name }), actorId: actor.userId },
      });
    }
    tags.set(tag.id, tag);
  }
  return [...tags.values()];
}

/** 查询过滤用：解析出存在的标签 ID；任一标签不存在时返回 null 表示必然无结果。 */
export async function resolveTagsForFilter(tx: Tx, refs: string[]): Promise<string[] | null> {
  const ids: string[] = [];
  for (const ref of refs) {
    const tag = await findTag(tx, ref);
    if (!tag) return null;
    ids.push(tag.id);
  }
  return ids;
}

/** 整体替换一个节点的标签，返回变化前后的标签，供写系统评论。 */
export async function replaceTags(
  tx: Tx,
  nodeType: NodeType,
  nodeId: string,
  tags: Tag[],
): Promise<{ from: Named[]; to: Named[] } | null> {
  const current = await tx.tagAssignment.findMany({ where: { nodeType, nodeId } });
  const currentIds = new Set(current.map((a) => a.tagId));
  const nextIds = new Set(tags.map((t) => t.id));
  const same = currentIds.size === nextIds.size && [...nextIds].every((tagId) => currentIds.has(tagId));
  if (same) return null;
  const before = await tx.tag.findMany({
    where: { id: { in: [...currentIds] } },
    select: { id: true, name: true },
  });
  await tx.tagAssignment.deleteMany({ where: { nodeType, nodeId } });
  if (tags.length > 0) {
    await tx.tagAssignment.createMany({
      data: tags.map((t) => ({ tagId: t.id, nodeType, nodeId })),
    });
  }
  return { from: before, to: tags.map((t) => ({ id: t.id, name: t.name })) };
}

/** 读取任意节点的标题和状态。 */
export async function getNodeRef(tx: Tx, ref: NodeRefInput): Promise<NodeRef> {
  const found = await findNodeRefs(tx, [ref]);
  const node = found.get(`${ref.type}:${ref.id}`);
  if (!node) throw notFound(nodeLabel(ref.type));
  return node;
}

export function nodeLabel(type: NodeType): string {
  return { topic: 'Topic', idea: '想法', requirement: '需求', task: '任务' }[type];
}

/** 批量读取节点引用，键为 "type:id"。 */
export async function findNodeRefs(tx: Tx, refs: NodeRefInput[]): Promise<Map<string, NodeRef>> {
  const ids = (type: NodeType) => [...new Set(refs.filter((r) => r.type === type).map((r) => r.id))];
  const result = new Map<string, NodeRef>();
  const add = (node: NodeRef) => result.set(`${node.type}:${node.id}`, node);

  const [topics, ideas, requirements, tasks] = await Promise.all([
    tx.topic.findMany({ where: { id: { in: ids('topic') } }, select: { id: true, name: true } }),
    tx.idea.findMany({
      where: { id: { in: ids('idea') } },
      select: { id: true, title: true, status: true },
    }),
    tx.requirement.findMany({
      where: { id: { in: ids('requirement') } },
      select: { id: true, title: true, status: true },
    }),
    tx.task.findMany({
      where: { id: { in: ids('task') } },
      select: { id: true, title: true, status: true },
    }),
  ]);
  topics.forEach((t) => add({ type: 'topic', id: t.id, title: t.name, status: null }));
  ideas.forEach((i) => add({ type: 'idea', id: i.id, title: i.title, status: i.status }));
  requirements.forEach((r) => add({ type: 'requirement', ...r }));
  tasks.forEach((t) => add({ type: 'task', ...t }));
  return result;
}
