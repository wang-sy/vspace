import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, createTestUser } from '../src/testing.ts';
import { listRequirements, search, type Ctx, type Db } from '../src/index.ts';
import { storedClientName } from '../src/domain/context.ts';

let db: Db;
let ctx: Ctx;
const date = (year: number) => new Date(Date.UTC(year, 0, 1));

beforeAll(async () => {
  db = await createTestDb();
  ctx = await createTestUser(db, '分页验收');
  const actorId = ctx.actor.userId!;
  const base = { title: '分页合成数据', type: 'feature', priority: 'P1', status: 'todo', createdById: actorId, updatedById: actorId, createdAt: date(2020), createdVia: 'agent' };
  await db.requirement.createMany({ data: ['a', 'b', 'c', 'd'].map(id => ({ ...base, id: 'r'+id, createdVia: id === 'c' ? 'web' : 'agent' })) });
  await db.task.createMany({ data: ['a', 'b', 'c', 'd'].map(id => ({ ...base, id: 't'+id, requirementId: 'r'+id })) });
  const comment = { nodeType: 'task', nodeId: 'ta', kind: 'user', via: 'web', authorId: actorId, createdAt: date(2021) };
  await db.comment.createMany({ data: [
    { ...comment, editedAt: date(2026), clientName: storedClientName({ ...ctx.actor, clientName: 'writer tools' }) },
    { ...comment, nodeId: 'td', createdAt: date(2030), clientName: 'history-intake' },
    { ...comment, nodeId: 'td', createdAt: date(2030), retracted: true },
    { ...comment, nodeId: 'td', createdAt: date(2030), authorId: null },
    { ...comment, nodeId: 'td', createdAt: date(2030), authorId: '' },
    { ...comment, nodeId: 'td', createdAt: date(2030), via: 'agent' },
  ] });
  const legacy = { ...base, title: '旧网页记录回退', createdVia: 'web' };
  await db.requirement.create({ data: { ...legacy, id: 'legacy-r' } });
  await db.task.create({ data: { ...legacy, id: 'legacy-t', requirementId: 'legacy-r' } });
  await db.comment.createMany({ data: [
    { ...comment, nodeType: 'requirement', nodeId: 'legacy-r', clientName: 'history-intake', createdAt: date(2030) },
    { ...comment, nodeId: 'legacy-t', clientName: '历史导入', createdAt: date(2030) },
  ] });
  const unmigratedList = await listRequirements(ctx, { query: legacy.title, limit: 1 });
  expect(unmigratedList[0]).toMatchObject({ businessActivityAt: date(2020).toISOString(), manualActivityAt: null, lastEvidencedAt: null });
  await db.$executeRawUnsafe('CREATE TABLE requirement_activity_evidence (req_id TEXT, event_at DATETIME)');
  await db.$executeRawUnsafe('CREATE INDEX req_date ON requirement_activity_evidence (req_id,event_at)');
  await db.$executeRawUnsafe('CREATE TABLE task_activity_evidence (task_id TEXT, event_at DATETIME)');
  await db.$executeRaw`INSERT INTO requirement_activity_evidence VALUES ('rb',${date(2025)}),('rb',${date(2026)}),('unmatched',${date(2040)})`;
  await db.$executeRaw`INSERT INTO task_activity_evidence VALUES ('tc',${date(2024)}),('unmatched',${date(2040)})`;
});
afterAll(async () => { await db.$disconnect(); });

it('ranks before loading page relations, with shared manual follow-ups, imported events, ties and unknown dates', async () => {
  const hydrated: string[][] = [];
  const traced = db.$extends({ query: { member: { async findMany({ args, query }) {
    const members = args.where?.nodeId;
    if (typeof members === 'object' && Array.isArray(members.in)) hydrated.push(members.in.slice().sort());
    return query(args);
  } } } });
  const tracked = { ...ctx, db: traced as unknown as Db };
  const listed = await listRequirements(tracked, { query: '分页合成', limit: 1 });
  expect(listed.map(row => row.id)).toEqual(['ra']);
  expect(hydrated).toEqual([['ra']]);
  hydrated.length = 0;
  const first = await search(tracked, { query: '分页合成', limit: 2, offset: 0 });
  expect(first.requirements.map(r => r.id)).toEqual(['ra','rb']);
  expect(first.tasks.map(t => t.id)).toEqual(['ta','tc']);
  expect(first.requirements[0]).toMatchObject({ manualActivityAt: date(2026).toISOString(), lastEvidencedAt: null });
  expect(first.requirements[1]).toMatchObject({ manualActivityAt: null, lastEvidencedAt: date(2026).toISOString() });
  expect(hydrated.sort()).toEqual([['ra','rb'],['ta','tc']]);
  hydrated.length = 0;
  const next = await search(tracked, { query: '分页合成', limit: 2, offset: 2 });
  expect(next.requirements.map(r => [r.id,r.businessActivityAt])).toEqual([['rc',date(2020).toISOString()],['rd',null]]);
  expect(next.tasks.map(t => [t.id,t.businessActivityAt])).toEqual([['tb',null],['td',null]]);
  expect(hydrated.sort()).toEqual([['rc','rd'],['tb','td']]);
  hydrated.length = 0;
  const end = await search(tracked, { query: '分页合成', limit: 2, offset: 4 });
  expect(end.requirements).toEqual([]);
  expect(end.tasks).toEqual([]);
  expect(hydrated).toEqual([]);
});

it('retains web creation as a fallback and never attributes a newer restricted import to a manual actor', async () => {
  const result = await search(ctx, { query: '旧网页记录回退' });
  const baseline = { businessActivityAt: date(2020).toISOString(), manualActivityAt: null, lastEvidencedAt: null };
  expect(result.requirements).toHaveLength(1);
  expect(result.requirements[0]).toMatchObject(baseline);
  expect(result.tasks).toHaveLength(1);
  expect(result.tasks[0]).toMatchObject(baseline);
});
