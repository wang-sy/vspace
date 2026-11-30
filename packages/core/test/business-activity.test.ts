import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, createTestUser } from '../src/testing.ts';
import { createRequirement, search, type Ctx, type Db } from '../src/index.ts';
let db: Db; let ctx: Ctx;
beforeAll(async () => { db = await createTestDb(); ctx = await createTestUser(db, '测试成员'); });
afterAll(async () => { await db.$disconnect(); });
it('unmigrated schema remains searchable with stable distinct pages', async () => {
  for (let i = 0; i < 4; i++) await createRequirement(ctx, {title: `活动分页示例 ${i}`});
  const first = await search(ctx, {query:'活动分页示例', limit:2, offset:0});
  const second = await search(ctx, {query:'活动分页示例', limit:2, offset:2});
  expect(new Set([...first.requirements, ...second.requirements].map(x => x.id)).size).toBe(4);
  expect(first.requirements.every(x => !!x.businessActivityAt)).toBe(true);
});
it('manual follow-up updates activity while an import cannot bump it', async () => {
  const { updateRequirement } = await import('../src/index.ts');
  await db.$executeRawUnsafe('ALTER TABLE "Requirement" ADD COLUMN last_evidenced_at DATETIME');
  await db.$executeRawUnsafe('ALTER TABLE "Requirement" ADD COLUMN business_activity_at DATETIME');
  const requirement = await createRequirement(ctx, {title:'人工跟进测试'});
  const old = new Date('2020-01-01T00:00:00Z');
  await db.$executeRaw`UPDATE "Requirement" SET last_evidenced_at = ${old}, business_activity_at = ${old} WHERE id = ${requirement.id}`;
  const before = await db.requirement.findUniqueOrThrow({where:{id: requirement.id}});
  await updateRequirement({...ctx, actor:{...ctx.actor, historicalImport:true, clientName:'history-intake'}}, {id: requirement.id, description:'历史补充'});
  const after = await db.requirement.findUniqueOrThrow({where:{id: requirement.id}});
  expect(after.lastActivityAt.getTime()).toBe(before.lastActivityAt.getTime());
  await updateRequirement(ctx, {id: requirement.id, description:'人工跟进'});
  const stored = await db.$queryRaw<{business_activity_at: Date}[]>`SELECT business_activity_at FROM "Requirement" WHERE id = ${requirement.id}`;
  expect(new Date(stored[0]!.business_activity_at).getTime()).toBeGreaterThan(old.getTime());
});

it('never treats imported text or plan dates as evidence', async () => {
  const { requirementActivities } = await import('../src/domain/business-activity.ts');
  const r = await createRequirement(ctx, {title: '日期不是活动'});
  await db.comment.deleteMany({where:{nodeType:'requirement',nodeId:r.id}});
  await db.requirement.update({where:{id:r.id},data:{createdVia:'agent', createdAt:new Date('2026-11-30T00:00:00Z')}});
  await db.comment.create({data:{nodeType:'requirement',nodeId:r.id,kind:'user',via:'agent',clientName:'历史导入',body:'计划上线 2029-12-30，截止日期 2030-01-01',createdAt:new Date('2026-11-30T00:00:00Z')}});
  const row = await db.requirement.findUniqueOrThrow({where:{id:r.id}});
  expect((await requirementActivities(db,[row])).get(r.id)?.businessActivityAt).toBeNull();
});
it('redacts imported source bodies and links from requirement and comments', async () => {
  const { addComment, getRequirement, listComments, commentVersions } = await import('../src/index.ts');
  const r = await createRequirement(ctx, {title:'受限来源'});
  const node = { type: 'requirement' as const, id: r.id };
  const source = await db.comment.create({ data: {
    nodeType: node.type, nodeId: r.id, kind: 'user', via: 'agent', clientName: 'history-intake',
    authorId: ctx.actor.userId, body: '私聊原文 secret-token om_secret',
    links: JSON.stringify(['https://private.example/secret']),
  } });
  const reply = await addComment(ctx, { node, parentId: source.id, body: '历史来源 · 来源受限' });
  const restrictedReply = await db.comment.create({ data: {
    nodeType: node.type, nodeId: r.id, parentId: source.id, kind: 'system', via: 'agent', clientName: '历史导入',
    actorId: ctx.actor.userId, event: JSON.stringify({ kind: 'changed', changes: [{ field: 'description', from: '', to: 'secret-token' }] }),
  } });
  const missingAuthor = await db.comment.create({ data: {
    nodeType: node.type, nodeId: r.id, kind: 'user', via: 'web', body: '保留的普通评论',
  } });
  const detail = JSON.stringify(await getRequirement(ctx,r.id));
  expect(detail).not.toContain('secret-token'); expect(detail).not.toContain('om_secret'); expect(detail).not.toContain('private.example');
  const list = await listComments(ctx, { node });
  const thread = list.find(c => c.id === source.id);
  expect(thread).toMatchObject({ restrictedSource: true, author: null, actor: null, clientName: null, links: [] });
  expect(thread?.replies.find(c => c.id === reply.id)).toMatchObject({ restrictedSource: false, author: { id: ctx.actor.userId }, body: reply.body });
  expect(thread?.replies.find(c => c.id === restrictedReply.id)).toMatchObject({ restrictedSource: true, actor: null, event: null });
  expect(list.find(c => c.id === missingAuthor.id)).toMatchObject({ restrictedSource: false, author: null, body: '保留的普通评论' });
  const comments = JSON.stringify(list);
  expect(comments).not.toContain('secret-token'); expect(comments).not.toContain('private.example'); expect(comments).toContain('来源受限');
  await expect(commentVersions(ctx,source.id)).rejects.toThrow('来源受限');
});

it('the timeline includes intervening activity days in the viewer’s timezone without revealing sources', async () => {
  const { aggregate } = await import('../src/index.ts');
  const req = await createRequirement(ctx, { title: '甘特历史事件' });
  await db.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS requirement_activity_evidence (req_id TEXT, event_at TEXT, kind TEXT)');
  for (const at of ['2025-01-01T00:00:00Z', '2025-06-02T17:00:00Z', '2025-06-03T01:00:00Z', '2026-05-01T00:00:00Z']) {
    await db.$executeRaw`INSERT INTO requirement_activity_evidence (req_id,event_at,kind) VALUES (${req.id},${at},'source')`;
  }
  const input = { query: req.title, includeActivityDates: true };
  const result = await aggregate(ctx, input);
  const days = result.requirements[0]?.activityDates ?? [];
  expect(days).toEqual(expect.arrayContaining(['2025-01-01', '2025-06-03', '2026-05-01']));
  expect(days.filter(day => day === '2025-06-03')).toHaveLength(1);
  expect(days).not.toContain('2025-06-02');
  expect((await aggregate(ctx, { query: req.title })).requirements[0]?.activityDates).toBeUndefined();
});
