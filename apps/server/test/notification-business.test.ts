import { createRequirement, createTask, createTopic, updateRequirement, updateTopic, updateTask, createIdea, addComment, link, statusLabel, type Db } from '@vspace/core';
import { createTestDb, createTestUser } from '@vspace/core/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { cardExcerpt } from '../src/notify/business.ts';
import { planDelivery } from '../src/notify/rules.ts';

let db: Db;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.$disconnect(); });

async function latest(nodeId: string) {
  const comment = await db.comment.findFirstOrThrow({ where: { nodeId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  return planDelivery(db, comment, 'https://space.example');
}

it('群绑定卡显示真实业务状态、负责人、目标、已完成及待办，排除历史来源与取消项', async () => {
  const actor = await createTestUser(db, '项目经理');
  const topic = await createTopic(actor, { name: '协作产品' });
  const req = await createRequirement(actor, {
    title: '按工作区授权', topicId: topic.id, status: 'planned', ownerId: actor.actor.userId,
    description: '## 目标\n按所选工作区限制成员访问。\n## 内部记录\n未公布的用户反馈\nhttps://private.example/doc',
  });
  await createTask(actor, { title: '定义成员角色', requirementId: req.id, status: 'done' });
  await createTask(actor, { title: '验证只读预览', requirementId: req.id, status: 'to_review' });
  await createTask(actor, { title: '旧授权方案', requirementId: req.id, status: 'cancelled' });
  await createTask(actor, { title: '本方向独立工作', topicId: topic.id });
  await db.comment.create({ data: { nodeId: req.id, nodeType: 'requirement', kind: 'user', via: 'agent', clientName: 'history-intake', body: '禁止展示的会议记录' } });
  await updateRequirement(actor, { id: req.id, chatId: 'oc_new' });
  const card = (await latest(req.id)).chats[0]!.message;
  expect(card.title).toBe('需求「按工作区授权」');
  expect(card.agentLink?.text).toBe('给 Agent 的需求链接');
  expect(card).not.toHaveProperty('agentPrompt');
  const content = card.lines.join('\n');
  expect(content).toContain('负责人 项目经理');
  expect(content).toContain('按所选工作区限制成员访问');
  expect(content).toContain('已完成 1 项，待办 1 项，已取消 1 项');
  expect(content).toContain('已完成 定义成员角色');
  expect(content).toContain('待办 验证只读预览（待验收）');
  expect(content).not.toMatch(/禁止展示|未公布|private\.example|oc_new|本方向独立工作|旧授权方案|已关联|绑定了群/);
  const current = await db.requirement.findUniqueOrThrow({ where: { id: req.id }, select: { status: true } });
  expect(content).toContain(statusLabel('requirement', current.status));

  await updateTopic(actor, { id: topic.id, chatId: 'oc_topic' });
  const topicCard = (await latest(topic.id)).chats[0]!.message;
  expect(topicCard.lines.join('\n')).toContain('已完成 1 项，待办 2 项，已取消 1 项');
});

it('描述摘录跳过代码、私密来源和联系方式，保留公开句及业务链接文字', () => {
  const raw = '## 目标\n[预览](https://private.example/path)可以按角色验证。\n负责人联系 ops@example.org。\n\n## 来源\n不公开的工单\n## 验收标准\n成员可切换工作区。\n```sh\nvspace show req abc\n```';
  expect(cardExcerpt(raw)).toBe('预览可以按角色验证。 成员可切换工作区。');
  expect(cardExcerpt('oc_old_group')).toBe('');
});

it('任务验收保留具体交接人，想法提及包含关联任务并隐藏来源及联系方式', async () => {
  const lead = await createTestUser(db, '协调人');
  const qa = await createTestUser(db, '验收同事');
  const task = await createTask(lead, { title: '复核预览权限', reviewerId: qa.actor.userId, assigneeId: lead.actor.userId });
  await updateTask(lead, { id: task.id, status: 'to_review' });
  const direct = (await latest(task.id)).direct.find(d => d.userId === qa.actor.userId)!;
  expect(direct.message.title).toContain('等你验收');
  expect(direct.message.lines).toContain('待验收 验收同事');
  expect(direct.message.lines.join(' ')).toContain('执行人 协调人');

  const idea = await createIdea(lead, { title: '让成员预览权限' });
  await link(lead, { a: { type: 'idea', id: idea.id }, b: { type: 'task', id: task.id } });
  await addComment(qa, { node: { type: 'idea', id: idea.id }, body: '请复核。联系 ops@example.org。', mentionIds: [lead.actor.userId] });
  const mentions = (await latest(idea.id)).direct.find(d => d.userId === lead.actor.userId)!;
  expect(mentions.message.title).toContain('提到了你');
  const lines = mentions.message.lines.join(' ');
  expect(lines).toContain('提出人 协调人');
  expect(lines).toContain('复核预览权限（待验收）');
  expect(lines).toContain('请复核。');
  expect(lines).not.toContain('ops@example.org');
});
