import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, Service, type Database } from '../src/index.js';
let orm: Database;
let service: Service;
const actor = { id: 'alice', source: 'web' };
beforeEach(async () => {
  const provider = process.env.TEST_DB_PROVIDER ?? 'sqlite';
  orm = await openDatabase(provider, provider === 'sqlite' ? ':memory:' : process.env.DATABASE_URL);
  await orm.schema.create();
  if (provider === 'postgresql') {
    for (const model of [
      orm.client.outbox,
      orm.client.commentVersion,
      orm.client.comment,
      orm.client.nodeTag,
      orm.client.link,
      orm.client.ideaSource,
      orm.client.tagChange,
      orm.client.tag,
      orm.client.node,
      orm.client.user,
    ])
      await model.deleteMany();
  }
  service = new Service(orm);
});
afterEach(async () => {
  await orm.close();
});
describe('domain', () => {
  it('distinguishes creation fields from subsequent changes in the activity stream', async () => {
    const req = await service.create('requirement', { title: 'R', ownerId: 'alice' }, actor);
    await service.update('requirement', req.id, { ownerId: 'bob' }, actor);
    const comments = (await service.get('requirement', req.id)).comments;
    expect(comments.some((c) => (c.payload as { field?: string })?.field === 'created')).toBe(true);
    expect(comments.some((c) => (c.payload as { field?: string; initial?: boolean })?.field === 'ownerId' && (c.payload as { initial?: boolean }).initial === true)).toBe(true);
    expect(comments.some((c) => (c.payload as { field?: string; initial?: boolean; newValue?: string })?.field === 'ownerId' && (c.payload as { newValue?: string }).newValue === 'bob' && !(c.payload as { initial?: boolean }).initial)).toBe(true);
  });

  it('advances a requirement when a task starts and finishes', async () => {
    const req = await service.create('requirement', { title: 'R' }, actor);
    const task = await service.create('task', { title: 'T', requirementId: req.id }, actor);
    await service.update('task', task.id, { status: '进行中' }, actor);
    expect((await service.get('requirement', req.id)).node.status).toBe('进行中');
    await service.update('task', task.id, { status: '已完成' }, actor);
    expect((await service.get('requirement', req.id)).node.status).toBe('验收中');
  });
});
describe('history and collaboration', () => {
  it('cancels unfinished tasks except exclusions', async () => {
    const req = await service.create('requirement', { title: 'R' }, actor);
    const a = await service.create('task', { title: 'A', requirementId: req.id }, actor);
    const b = await service.create('task', { title: 'B', requirementId: req.id }, actor);
    await service.update(
      'requirement',
      req.id,
      { status: '已取消', reason: '取消', excludedTaskIds: [b.id] },
      actor,
    );
    expect((await service.get('task', a.id)).node.status).toBe('已取消');
    expect((await service.get('task', b.id)).node.status).toBe('待开始');
  });
  it('pauses and resumes, records delay and field history', async () => {
    const req = await service.create(
      'requirement',
      { title: 'R', status: '进行中', planEnd: '2026-12-01' },
      actor,
    );
    await service.update('requirement', req.id, { status: '已暂停', reason: '等待' }, actor);
    await service.update('requirement', req.id, { status: '恢复' }, actor);
    await service.update('requirement', req.id, { planEnd: '2026-12-10', reason: '延期' }, actor);
    const r = (await service.get('requirement', req.id)).node;
    expect(r.status).toBe('进行中');
    expect(r.delayCount).toBe(1);
    const history = await service.history(req.id, 'planEnd');
    expect(history.length).toBeGreaterThanOrEqual(1);
    expect(history.at(-1)?.payload).toMatchObject({
      field: 'planEnd',
      reason: '延期',
      actor: 'alice',
    });
  });
  it('keeps reply threads flat and allows replacing a decision', async () => {
    const req = await service.create('requirement', { title: 'R' }, actor);
    const root = await service.addComment(
      { node: { kind: 'requirement', id: req.id }, content: 'root', decision: true },
      actor,
    );
    const reply = await service.addComment(
      { node: { kind: 'requirement', id: req.id }, content: 'reply', parentId: root.id },
      actor,
    );
    const nested = await service.addComment(
      {
        node: { kind: 'requirement', id: req.id },
        content: 'nested',
        parentId: reply.id,
        decision: true,
      },
      actor,
    );
    expect(nested.parentId).toBe(root.id);
    await service.markDecision(root.id, actor, { supersededBy: nested.id });
    expect((await service.thread(root.id)).find((c) => c.id === root.id)?.supersededBy).toBe(
      nested.id,
    );
  });
  it('renames and merges tags while preserving references', async () => {
    const idea = await service.create('idea', { title: 'I' }, actor);
    const a = await service.tag({ name: 'old' }, actor);
    const b = await service.tag({ name: 'target' }, actor);
    await service.setTag(idea.id, a.id, true, actor);
    await service.updateTag(a.id, { name: 'renamed' }, actor);
    await service.mergeTags(a.id, b.id, actor);
    expect((await service.byTags([b.id])).map((n) => n.id)).toContain(idea.id);
    expect((await service.tags()).find((t) => t.id === a.id)?.mergedInto).toBe(b.id);
  });
  it('handles links and none filters', async () => {
    const a = await service.create('idea', { title: 'I' }, actor);
    const b = await service.create('requirement', { title: 'R' }, actor);
    const l = await service.link(a.id, b.id, actor);
    expect(l.active).toBe(true);
    expect((await service.list('requirement', { topicId: '无' })).map((n) => n.id)).toContain(b.id);
    expect((await service.history(a.id, 'link')).length).toBe(1);
  });
  it('returns my review queue and team blockers', async () => {
    const t = await service.create(
      'task',
      { title: 'T', reviewerId: 'alice', status: '待验收', blocked: true, blockedReason: '等待' },
      actor,
    );
    const board = await service.dashboard('alice');
    expect(board.my.awaitingReview.map((n) => n.id)).toContain(t.id);
    expect(board.team.blocked.map((n) => n.id)).toContain(t.id);
  });
});
it('searches case insensitively through ORM LIKE', async () => {
  const n = await service.create('idea', { title: 'Find THIS Item' }, actor);
  expect((await service.search('this')).map((x) => x.id)).toContain(n.id);
});
it('rolls back invalid blocked updates and their comments', async () => {
  const n = await service.create('requirement', { title: 'R' }, actor);
  const before = (await service.history(n.id)).length;
  await expect(service.update('requirement', n.id, { blocked: true }, actor)).rejects.toThrow();
  expect((await service.get('requirement', n.id)).node.blocked).toBe(false);
  expect((await service.history(n.id)).length).toBe(before);
});
it('retains the original reason on a blocked transition after unblocking', async () => {
  const n = await service.create('requirement', { title: 'R' }, actor);
  await service.update('requirement', n.id, { blocked: true, blockedReason: '等待账号' }, actor);
  await service.update('requirement', n.id, { blocked: false, blockedReason: null }, actor);
  const events = await service.history(n.id, 'blocked');
  const blocked = events.find((event) => (event.payload as { newValue?: boolean }).newValue);
  expect((blocked?.payload as { reason?: string }).reason).toBe('等待账号');
});
it('attributes automatic requirement progress to the task operator', async () => {
  const req = await service.create('requirement', { title: 'R' }, actor);
  const task = await service.create('task', { title: '执行任务', requirementId: req.id }, actor);
  await service.update('task', task.id, { status: '进行中' }, actor);
  const events = await service.history(req.id, 'status');
  const payload = events.at(-1)?.payload as { actor?: string; reason?: string };
  expect(payload.actor).toBe(actor.id);
  expect(payload.reason).toContain('执行任务');
});
it('keeps user comment edits and rejects other authors', async () => {
  const n = await service.create('idea', { title: 'I' }, actor);
  const c = await service.addComment({ node: { kind: 'idea', id: n.id }, content: 'first' }, actor);
  await expect(service.editComment(c.id, { id: 'other', source: 'web' }, 'bad')).rejects.toThrow();
  await service.editComment(c.id, actor, 'second');
  expect((await service.thread(c.id))[0]?.content).toBe('second');
});
it('sets standard defaults and recognizes links in comments', async () => {
  const r = await service.create('requirement', { title: 'R' }, actor);
  const t = await service.create('task', { title: 'T' }, actor);
  expect(r.priority).toBe('P2');
  expect(r.type).toBe('产品需求');
  expect(t.priority).toBe('P2');
  expect(t.type).toBe('任务');
  const c = await service.addComment(
    { node: { kind: 'requirement', id: r.id }, content: 'PRD https://example.com/prd。' },
    actor,
  );
  expect(c.links).toEqual(['https://example.com/prd']);
});
it('creates a decision when an idea starts with a conclusion', async () => {
  const idea = await service.create(
    'idea',
    { title: 'I', status: '已有结论', conclusion: '继续' },
    actor,
  );
  expect((await service.decisions({ nodeId: idea.id })).map((x) => x.content)).toContain('继续');
});

it('returns a requirement to progress when a task is sent back', async () => {
  const req = await service.create('requirement', { title: 'R', status: '验收中' }, actor);
  const task = await service.create(
    'task',
    { title: 'T', requirementId: req.id, status: '待验收' },
    actor,
  );
  await service.update('task', task.id, { status: '进行中' }, actor);
  expect((await service.get('requirement', req.id)).node.status).toBe('进行中');
  expect((await service.history(req.id, 'status')).at(-1)?.payload).toMatchObject({
    actor: actor.id,
    reason: '任务「T」状态变化自动触发',
  });
});
it('follows requirement topic and exposes unfinished tasks, sources and comment versions', async () => {
  const topic = await service.create('topic', { title: 'topic' }, actor);
  const idea = await service.create('idea', { title: 'idea' }, actor);
  const req = await service.convertIdea(idea.id, { title: 'R', topicId: topic.id }, actor);
  const task = await service.create('task', { title: 'T', requirementId: req.id }, actor);
  const c = await service.addComment(
    { node: { kind: 'task', id: task.id }, content: 'before' },
    actor,
  );
  await service.editComment(c.id, actor, 'after');
  const context = await service.get('requirement', req.id);
  expect(context.tasks[0]?.topicId).toBe(topic.id);
  expect(context.unfinishedTasks).toBe(1);
  expect(context.sourceNodes[0]?.id).toBe(idea.id);
  expect(context.commentVersions[0]?.content).toBe('before');
  expect(req.priority).toBe('P2');
});
it('filters decisions by person and time and exposes tag history', async () => {
  const idea = await service.create('idea', { title: 'I' }, actor);
  await service.addComment(
    {
      node: { kind: 'idea', id: idea.id },
      content: 'Decision',
      decision: true,
      decisionAt: '2026-01-01T00:00:00.000Z',
      decisionBy: ['bob'],
    },
    actor,
  );
  expect(
    await service.decisions({
      decisionBy: 'bob',
      from: '2025-01-01',
      to: '2026-01-01',
      q: 'decision',
    }),
  ).toHaveLength(1);
  const tag = await service.tag({ name: 'tag' }, actor);
  await service.updateTag(tag.id, { archived: true }, actor);
  expect(await service.tagHistory(tag.id)).toHaveLength(2);
});
