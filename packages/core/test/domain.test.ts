import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addComment,
  convertIdea,
  createIdea,
  createRequirement,
  createTask,
  createTopic,
  getRequirement,
  history,
  link,
  listByTags,
  listComments,
  listDecisions,
  listRequirements,
  listTasks,
  markDecision,
  mergeTags,
  myItems,
  overview,
  retractComment,
  editComment,
  updateIdea,
  updateRequirement,
  updateTask,
  getTask,
  listTags,
  type Ctx,
  type Db,
} from '../src/index.ts';
import { createTestDb, createTestUser } from '../src/testing.ts';

let db: Db;
let lin: Ctx;
let zhou: Ctx;
let xu: Ctx;

beforeAll(async () => {
  db = await createTestDb();
  lin = await createTestUser(db, '林夏');
  zhou = await createTestUser(db, '周舟', 'agent');
  xu = await createTestUser(db, '许宁');
});

afterAll(async () => {
  await db.$disconnect();
});

describe('需求与任务', () => {
  it('新建需求默认待排期，未填 Topic 时出现在未归类里', async () => {
    const requirement = await createRequirement(lin, { title: '支持 Apple Pay' });
    expect(requirement.status).toBe('backlog');
    expect(requirement.priority).toBe('P2');
    expect(requirement.topic).toBeNull();
    const unclassified = await listRequirements(lin, { topicId: 'none' });
    expect(unclassified.map((r) => r.id)).toContain(requirement.id);
  });

  it('任务开工、全部完成、验收退回时自动推进需求状态，并注明触发任务', async () => {
    const topic = await createTopic(lin, { name: '会员与支付' });
    const requirement = await createRequirement(lin, {
      title: '会员自动续费',
      topicId: '会员与支付',
      priority: 'P1',
      participantIds: ['周舟', '许宁'],
      status: 'planned',
    });
    expect(requirement.topic?.id).toBe(topic.id);
    expect(requirement.participants.map((p) => p.name)).toEqual(['周舟', '许宁']);

    const page = await createTask(lin, {
      title: '续费设置页',
      requirementId: requirement.id,
      assigneeId: '周舟',
      reviewerId: '许宁',
    });
    const api = await createTask(lin, { title: '续费扣款服务', requirementId: requirement.id });
    expect(page.topic?.id).toBe(topic.id);

    await updateTask(zhou, { id: page.id, status: 'in_progress' });
    let current = await getRequirement(lin, requirement.id);
    expect(current.status).toBe('in_progress');
    expect(current.actualStartAt).not.toBeNull();

    await updateTask(zhou, { id: page.id, status: 'done' });
    await updateTask(lin, { id: api.id, status: 'cancelled' });
    current = await getRequirement(lin, requirement.id);
    expect(current.status).toBe('in_progress');

    await updateTask(lin, { id: api.id, status: 'done' });
    current = await getRequirement(lin, requirement.id);
    expect(current.status).toBe('reviewing');

    await updateTask(xu, { id: page.id, status: 'in_progress' });
    current = await getRequirement(lin, requirement.id);
    expect(current.status).toBe('in_progress');

    const auto = await history(lin, { node: { type: 'requirement', id: requirement.id }, field: 'status' });
    const last = auto.at(-1);
    expect(last?.actor).toBeNull();
    expect(last?.event.kind === 'changed' && last.event.triggeredBy?.id).toBe(page.id);
  });

  it('改预计上线记录原因并累计延期次数', async () => {
    const requirement = await createRequirement(lin, { title: '会员专属折扣', dueDate: '2026-12-20' });
    await updateRequirement(lin, { id: requirement.id, dueDate: '2027-01-10', reason: '等渠道签约' });
    const current = await getRequirement(lin, requirement.id);
    expect(current.delayCount).toBe(1);
    const entries = await history(lin, { node: { type: 'requirement', id: requirement.id }, field: 'dueDate' });
    expect(entries).toHaveLength(1);
    const event = entries[0]?.event;
    expect(event?.kind === 'changed' && event.reason).toBe('等渠道签约');
  });

  it('取消需求需要原因，默认一起取消未完成任务，并生成决策', async () => {
    const requirement = await createRequirement(lin, { title: '误建的需求' });
    const task = await createTask(lin, { title: '子任务', requirementId: requirement.id });
    await expect(updateRequirement(lin, { id: requirement.id, status: 'cancelled' })).rejects.toThrow(
      '原因',
    );
    const cancelled = await updateRequirement(lin, {
      id: requirement.id,
      status: 'cancelled',
      reason: '误建',
    });
    expect(cancelled.status).toBe('cancelled');
    expect((await getTask(lin, task.id)).status).toBe('cancelled');
    expect(cancelled.decisions.map((d) => d.body)).toContain('误建');
  });

  it('阻塞是独立标记，需要原因，不改变状态', async () => {
    const task = await createTask(zhou, { title: '联调', status: 'in_progress', assigneeId: '周舟' });
    await expect(updateTask(zhou, { id: task.id, blocked: true })).rejects.toThrow('原因');
    const blocked = await updateTask(zhou, {
      id: task.id,
      blocked: true,
      blockedReason: '等支付渠道的测试账号',
    });
    expect(blocked.blocked).toBe(true);
    expect(blocked.status).toBe('in_progress');
    const mine = await myItems(zhou);
    expect(mine.blocked.tasks.map((t) => t.id)).toContain(task.id);
    const team = await overview(lin);
    expect(team.blocked.map((b) => b.id)).toContain(task.id);
  });

  it('零碎任务可以直接挂在 Topic 下，按 Topic 查得到', async () => {
    await createTopic(lin, { name: '账号与安全' });
    const task = await createTask(lin, { title: '修改用户协议条款', topicId: '账号与安全' });
    const tasks = await listTasks(lin, { topicId: '账号与安全', directOnly: true });
    expect(tasks.map((t) => t.id)).toEqual([task.id]);
  });
});

describe('想法、标签与决策', () => {
  it('想法写结论生成决策，转成需求后记录来源', async () => {
    const idea = await createIdea(lin, { title: '做一个团队需求协作工具', tags: ['内部工具'] });
    expect(idea.status).toBe('open');
    await expect(updateIdea(lin, { id: idea.id, status: 'concluded' })).rejects.toThrow('结论');
    await updateIdea(lin, { id: idea.id, status: 'concluded', conclusion: '做，先做网页和 MCP' });
    const converted = await convertIdea(lin, {
      id: idea.id,
      requirements: [{ title: '后端与数据模型' }, { title: 'MCP' }],
    });
    expect(converted.status).toBe('converted');
    expect(converted.requirements).toHaveLength(2);
    const firstId = converted.requirements[0]?.id ?? '';
    const requirement = await getRequirement(lin, firstId);
    expect(requirement.sourceIdeas.map((i) => i.id)).toEqual([idea.id]);
    const decisions = await listDecisions(lin, { node: { type: 'idea', id: idea.id } });
    expect(decisions[0]?.body).toBe('做，先做网页和 MCP');
  });

  it('打标签时自动新建，合并后内容跟着走', async () => {
    const a = await createTask(lin, { title: '合规检查', tags: ['合规'] });
    const b = await createRequirement(lin, { title: '隐私政策更新', tags: ['法务'] });
    const tags = await listTags(lin);
    const source = tags.find((t) => t.name === '合规');
    const target = tags.find((t) => t.name === '法务');
    expect(source && target).toBeTruthy();
    if (!source || !target) return;
    await mergeTags(lin, { sourceId: source.id, targetId: target.id });
    const items = await listByTags(lin, { tags: ['合规'] });
    expect(items.tasks.map((t) => t.id)).toContain(a.id);
    expect(items.requirements.map((r) => r.id)).toContain(b.id);
    expect((await listTags(lin)).some((t) => t.name === '合规')).toBe(false);
  });

  it('评论支持一层回复、编辑、撤回和决策取代', async () => {
    const requirement = await createRequirement(lin, { title: '续费失败重试' });
    const task = await createTask(lin, { title: '重试逻辑', requirementId: requirement.id });
    const node = { type: 'requirement' as const, id: requirement.id };
    const first = await addComment(lin, { node, body: '失败后重试 3 次', isDecision: true });
    const reply = await addComment(zhou, { node, body: '收到', parentId: first.id });
    const nested = await addComment(xu, { node, body: '@林夏 间隔多久？', parentId: reply.id });
    expect(nested.parentId).toBe(first.id);
    await addComment(zhou, { node: { type: 'task', id: task.id }, body: 'MR https://git.example.com/a/b/merge_requests/12' });

    const stream = await listComments(lin, { node });
    const top = stream.find((c) => c.id === first.id);
    expect(top?.replies.map((r) => r.id)).toEqual([reply.id, nested.id]);
    expect(stream.some((c) => c.node.type === 'task' && c.links[0]?.kind === 'mr')).toBe(true);

    const mentions = (await myItems(lin)).mentions.map((m) => m.id);
    expect(mentions).toContain(nested.id);

    const edited = await editComment(zhou, { id: reply.id, body: '收到，今天改' });
    expect(edited.edited).toBe(true);
    await expect(editComment(lin, { id: reply.id, body: 'x' })).rejects.toThrow('自己');
    const retracted = await retractComment(zhou, reply.id);
    expect(retracted.retracted).toBe(true);
    expect(retracted.body).toBe('');

    const second = await addComment(lin, { node, body: '改为重试 5 次', isDecision: true });
    await markDecision(lin, { id: first.id, isDecision: true, supersededBy: second.id });
    const active = await listDecisions(lin, { node });
    expect(active.map((d) => d.id)).toEqual([second.id]);
  });

  it('关联是双向的，两边都能看到并生成系统评论', async () => {
    const a = await createRequirement(lin, { title: 'A' });
    const b = await createRequirement(lin, { title: 'B' });
    await link(lin, { a: { type: 'requirement', id: a.id }, b: { type: 'requirement', id: b.id } });
    expect((await getRequirement(lin, a.id)).links.map((l) => l.id)).toEqual([b.id]);
    expect((await getRequirement(lin, b.id)).links.map((l) => l.id)).toEqual([a.id]);
    const entries = await history(lin, { node: { type: 'requirement', id: b.id } });
    expect(entries.some((e) => e.event.kind === 'linked')).toBe(true);
  });
});
