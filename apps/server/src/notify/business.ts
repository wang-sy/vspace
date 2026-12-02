// 卡片只从节点正文、结构化状态和关联任务取材。历史证据、私聊、导入备注不参与摘要。
import { isTaskClosed, statusLabel, type Db, type NodeType } from '@vspace/core';

const sourceHeading = /^(?:(?:历史|受限|私有)?来源(?:记录)?|原文|证据(?:材料)?|参考(?:链接|资料)|内部(?:记录|备注|系统)|保密信息|隐私|密钥|机器人指令|agent 指令|技术细节)(?:\s*[：:]|\s*$)/i;
const businessHeading = /^(?:业务目标|目标|需求背景|背景|需求描述|描述|交付内容|验收标准|下一步|结论)(?:\s*[：:]|\s*$)/;
const privateDetails = [
  /\b(?:oc_|ou_|on_|om_|cli_)[\w-]+|<at\b/i,
  /\bvspace\s+(?:call|show|login)\b|\b(?:get|list|create|update)_(?:requirements?|tasks?|ideas?|topics?|comments?|history)\b/i,
  /\b(?:kubectl|curl|ssh|docker exec|git clone)\s+[-/\w]|\/open-apis\/|\/(?:Users|home|var|opt)\/|\b[\w.-]+\.(?:internal|local|knoffice\.tech)\b/i,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|(?:^|\D)1[3-9]\d{9}(?:\D|$)/i,
  /(?:密码|密钥|访问令牌|token|secret|authorization)\s*[:=：]|\bBearer\s+[\w.-]+/i,
];

/** 提取可读的正文，源记录、命令和联系方式所在的片段不转发到群。 */
export function cardExcerpt(value: string, max = 120): string {
  const text = value.replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/\[([^\]\n]+)\]\((?:https?:\/\/|\/)[^)]+\)/gi, '$1');
  const parts: string[] = [];
  let inSource = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:#{1,6}\s*|[-*>]+\s*|\d+[.)、]\s*)/, '').replace(/\*\*/g, '').trim();
    if (sourceHeading.test(line)) { inSource = true; continue; }
    if (/^\s*#/.test(raw) || businessHeading.test(line)) inSource = false;
    if (inSource) continue;
    const body = line.replace(businessHeading, '').trim();
    for (const segment of body.split(/(?<=[。！？；])/u)) {
      if (privateDetails.some(pattern => pattern.test(segment))) continue;
      const clean = segment.replace(/(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s，。；！？）】<>]+/gi, '').replace(/(?:来源|证据|原文|内部备注)\s*[：:].*$/u, '').trim();
      if (clean && !/^[\s\p{P}\p{S}]*$/u.test(clean)) parts.push(clean);
    }
    if (parts.join(' ').length >= max) break;
  }
  const flat = parts.join(' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

async function nodeFacts(db: Db, type: NodeType, id: string) {
  if (type === 'topic') {
    const row = await db.topic.findUnique({ where: { id }, select: { archived: true, description: true, ownerId: true } });
    return row && { state: row.archived ? '已归档' : '未归档', description: row.description, owners: row.ownerId ? [row.ownerId] : [], reviewers: [], extra: '' };
  }
  if (type === 'idea') {
    const row = await db.idea.findUnique({ where: { id }, select: { status: true, description: true, proposerId: true, conclusion: true } });
    const conclusion = cardExcerpt(row?.conclusion ?? '');
    return row && { state: statusLabel(type, row.status), description: row.description, owners: [row.proposerId], reviewers: [], extra: conclusion && '结论 ' + conclusion };
  }
  const select = { status: true, description: true, blocked: true, blockedReason: true, dueDate: true } as const;
  const [row, members] = await Promise.all([
    type === 'task' ? db.task.findUnique({ where: { id }, select }) : db.requirement.findUnique({ where: { id }, select }),
    db.member.findMany({ where: { nodeType: type, nodeId: id, duty: { in: ['owner', 'reviewer'] } }, select: { userId: true, duty: true } }),
  ]);
  if (!row) return null;
  const reason = cardExcerpt(row.blockedReason ?? '');
  const extra = row.blocked ? ('阻塞' + (reason ? ' ' + reason : '')) : row.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(row.dueDate) ? '截止 ' + row.dueDate : '';
  return { state: statusLabel(type, row.status), description: row.description, owners: members.filter(m => m.duty === 'owner').map(m => m.userId),
    reviewers: type === 'task' && row.status === 'to_review' ? members.filter(m => m.duty === 'reviewer').map(m => m.userId) : [], extra };
}

async function taskScope(db: Db, type: NodeType, id: string) {
  if (type === 'requirement') return { requirementId: id };
  if (type === 'topic') {
    const children = await db.requirement.findMany({ where: { topicId: id }, select: { id: true } });
    return { OR: [{ topicId: id, requirementId: null }, { requirementId: { in: children.map(r => r.id) } }] };
  }
  const [links, converted] = await Promise.all([
    db.link.findMany({
      where: { OR: [{ aType: type, aId: id, bType: 'task' }, { bType: type, bId: id, aType: 'task' }] },
      select: { aType: true, aId: true, bId: true },
    }),
    type === 'idea' ? db.requirementSourceIdea.findMany({ where: { ideaId: id }, select: { requirementId: true } }) : [],
  ]);
  if (!links.length && !converted.length) return null;
  const taskIds = links.map(l => l.aType === type && l.aId === id ? l.bId : l.aId);
  return { OR: [{ id: { in: taskIds } }, { requirementId: { in: converted.map(r => r.requirementId) } }] };
}

async function taskProgress(db: Db, type: NodeType, id: string) {
  const scope = await taskScope(db, type, id);
  if (!scope) return [];
  const [counts, done, open] = await Promise.all([
    db.task.groupBy({ by: ['status'], where: scope, _count: true }),
    db.task.findFirst({ where: { ...scope, status: 'done' }, select: { title: true }, orderBy: [{ actualDoneAt: 'desc' }, { id: 'asc' }] }),
    db.task.findMany({ where: { ...scope, status: { notIn: ['done', 'cancelled'] } }, select: { title: true, status: true }, take: 2,
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] }),
  ]);
  if (!counts.length) return [];
  const finished = counts.find(c => c.status === 'done')?._count ?? 0;
  const cancelled = counts.find(c => c.status === 'cancelled')?._count ?? 0;
  const todo = counts.reduce((n, c) => n + (isTaskClosed(c.status) ? 0 : c._count), 0);
  const lines = [`任务 已完成 ${finished} 项，待办 ${todo} 项${cancelled ? `，已取消 ${cancelled} 项` : ''}`];
  const complete = cardExcerpt(done?.title ?? '', 60);
  if (complete) lines.push('已完成 ' + complete);
  const next = open.flatMap(t => {
    const title = cardExcerpt(t.title, 56);
    return title ? [`${title}（${statusLabel('task', t.status)}）`] : [];
  });
  if (next.length) lines.push('待办 ' + next.join('、'));
  return lines;
}

export async function nodeBusinessLines(db: Db, type: NodeType, id: string) {
  const [facts, tasks] = await Promise.all([nodeFacts(db, type, id), taskProgress(db, type, id)]);
  if (!facts) return [];
  const people = [...facts.owners, ...facts.reviewers];
  const users = people.length ? await db.user.findMany({ where: { id: { in: people } },
    orderBy: { name: 'asc' }, select: { id: true, name: true } }) : [];
  const names = (ids: string[]) => users.filter(u => ids.includes(u.id)).map(u => cardExcerpt(u.name, 28)).filter(Boolean);
  const owners = names(facts.owners);
  const reviewers = names(facts.reviewers);
  const ownerLabel = type === 'idea' ? '提出人' : type === 'task' ? '执行人' : '负责人';
  const state = '状态 ' + facts.state + (owners.length ? ` · ${ownerLabel} ${owners.join('、')}` : '');
  // Keep the first complete thought in the card. The detail page retains the full description.
  const excerpt = cardExcerpt(facts.description, 140);
  const description = excerpt.match(/^[^。！？；]+[。！？；]/u)?.[0].replace(/；$/u, '。') ?? excerpt;
  return [state, ...(description ? ['说明 ' + description] : []), ...(facts.extra ? [facts.extra] : []),
    ...(reviewers.length ? ['待验收 ' + reviewers.join('、')] : []), ...tasks];
}
