import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeMember, createRequirement, createTask, history, listRequirements, listTasks, myItems, updateRequirement, updateTask, type Ctx, type Db } from '../src/index.ts';
import { createTestDb, createTestUser } from '../src/testing.ts';

let db: Db;
let a: Ctx;
let b: Ctx;
let c: Ctx;
beforeAll(async () => { db = await createTestDb(); a = await createTestUser(db, '甲'); b = await createTestUser(db, '乙'); c = await createTestUser(db, '丙'); });
afterAll(async () => { await db.$disconnect(); });
describe('多职责成员', () => {
  it('支持多负责人、自由角色、增量调整、筛选与和我相关', async () => {
    const r = await createRequirement(a, { title: '多角色', members: [{ user: a.actor.userId, duty: 'owner', role: '产品' }, { user: b.actor.userId, duty: 'owner', role: '前端' }, { user: c.actor.userId, duty: 'member', role: '自定义' }] });
    expect(r.owners).toHaveLength(2);
    expect((await myItems(c)).ownedRequirements.map((x) => x.id)).toContain(r.id);
    expect((await listRequirements(a, { ownerId: b.actor.userId })).map((x) => x.id)).toContain(r.id);
    expect((await listRequirements(a, { memberId: c.actor.userId, role: '自定义' })).map((x) => x.id)).toContain(r.id);
    await changeMember(a, { node: { type: 'requirement', id: r.id }, action: 'update', user: c.actor.userId, duty: 'member', role: '测试' });
    expect((await history(a, { node: { type: 'requirement', id: r.id }, field: 'members' })).length).toBe(1);
    await changeMember(a, { node: { type: 'requirement', id: r.id }, action: 'add', user: b.actor.userId, duty: 'member', role: '设计' });
    await changeMember(a, { node: { type: 'requirement', id: r.id }, action: 'remove', user: b.actor.userId, duty: 'member' });
    await expect(changeMember(a, { node: { type: 'requirement', id: r.id }, action: 'add', user: b.actor.userId, duty: 'reviewer' })).rejects.toThrow();
    await expect(changeMember(a, { node: { type: 'requirement', id: r.id }, action: 'add', user: b.actor.userId, duty: 'member', role: '长'.repeat(21) })).rejects.toThrow();
    const legacy = await updateRequirement(a, { id: r.id, ownerId: b.actor.userId });
    expect(legacy.owners.map((x) => x.id)).toEqual([b.actor.userId]);
    expect(legacy.members.find((m) => m.user.id === b.actor.userId && m.duty === 'owner')?.role).toBe('前端');
    await expect(updateRequirement(a, { id: r.id, members: [], ownerId: b.actor.userId })).rejects.toThrow('不能同时');
    expect(legacy.members.find((m) => m.user.id === c.actor.userId)?.role).toBe('测试');
  });
  it('增量调整保留其他成员和创建时间', async () => {
    const r = await createRequirement(a, { title: '成员增量', members: [{ user: a.actor.userId, duty: 'owner' }] });
    const where = { nodeType: 'requirement', nodeId: r.id };
    const before = await db.member.findFirstOrThrow({ where });
    await Promise.all([
      changeMember(a, { node: { type: 'requirement', id: r.id }, action: 'add', user: b.actor.userId, duty: 'member' }),
      changeMember(a, { node: { type: 'requirement', id: r.id }, action: 'add', user: c.actor.userId, duty: 'member' }),
    ]);
    const rows = await db.member.findMany({ where });
    expect(rows).toHaveLength(3);
    expect(rows.find(m => m.userId === a.actor.userId)?.createdAt).toEqual(before.createdAt);
  });
  it('保留多个验收人并兼容旧执行人输入', async () => {
    const t = await createTask(a, { title: '多人验收', members: [{ user: a.actor.userId, duty: 'owner' }, { user: b.actor.userId, duty: 'reviewer' }, { user: c.actor.userId, duty: 'reviewer' }] });
    const updated = await updateTask(a, { id: t.id, status: 'to_review', assigneeId: b.actor.userId });
    expect(updated.reviewers).toHaveLength(2);
    expect(updated.assignee?.id).toBe(b.actor.userId);
    expect((await myItems(c)).toReview.map((x) => x.id)).toContain(t.id);
    expect((await listTasks(a, { reviewerId: c.actor.userId })).map((x) => x.id)).toContain(t.id);
  });
});
