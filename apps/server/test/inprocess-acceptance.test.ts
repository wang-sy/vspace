import * as core from '@vspace/core';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb } from '@vspace/core/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { NoopAdapter } from '../src/im/adapter.ts';

let db: core.Db;
let app: ReturnType<typeof createApp>;
let cookie: string;
const previous = process.env.NOTIFICATIONS_ENABLED;
const config = loadConfig({ AUTH_DEV_LOGIN: 'true', NOTIFICATIONS_ENABLED: 'false' });
const request = (path: string, method = 'GET', body?: unknown, auth = cookie) => app.request(path, { method, headers: { cookie: auth, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const write = async (path: string, method: string, body: unknown) => {
  const res = await request(path, method, body);
  const data = await res.json() as Record<string, unknown>;
  expect(res.ok, `${method} ${path}: ${JSON.stringify(data)}`).toBe(true);
  return data;
};
beforeAll(async () => {
  process.env.NOTIFICATIONS_ENABLED = 'false';
  if (process.env.VSPACE_ACCEPTANCE_COPY) {
    const copy = join(mkdtempSync(join(tmpdir(), 'vspace-acceptance-')), 'copy.sqlite');
    execFileSync('sqlite3', [`file:${process.env.VSPACE_ACCEPTANCE_COPY}?mode=ro`, `.backup ${copy}`]);
    db = core.createDb(`file:${copy}`);
  } else db = await createTestDb();
  app = createApp({ db, config, im: new NoopAdapter() });
  const res = await request('/auth/dev-login', 'POST', { username: '验收用户' }, '');
  cookie = res.headers.get('set-cookie')!.split(';')[0]!;
});
afterAll(async () => { await db.$disconnect(); if (previous === undefined) delete process.env.NOTIFICATIONS_ENABLED; else process.env.NOTIFICATIONS_ENABLED = previous; });

it('进程内生命周期：写入后读回、完成处理、收尾、合并和评论', async () => {
  const pendingBefore = await db.outbox.count({ where: { status: 'pending' } });
  const source = await write('/api/topics', 'POST', { name: '源主题' });
  const target = await write('/api/topics', 'POST', { name: '目标主题' });
  const user = await db.user.findFirstOrThrow({ where: { name: '验收用户' } });
  const ids: string[] = [];
  for (const mode of ['done', 'cancel', 'keep'] as const) {
    const req = await write('/api/requirements', 'POST', { title: `需求-${mode}`, topicId: source.id });
    const id = String(req.id); ids.push(id);
    expect((await db.requirement.findUniqueOrThrow({ where: { id } })).title).toBe(`需求-${mode}`);
    await write(`/api/requirements/${id}`, 'PATCH', { title: `编辑-${mode}`, members: [{ user: user.id, duty: 'owner', role: '测试' }], plannedStartDate: '2026-12-01', dueDate: '2026-12-10' });
    expect(await db.requirement.findUniqueOrThrow({ where: { id } })).toMatchObject({ title: `编辑-${mode}`, plannedStartDate: '2026-12-01', dueDate: '2026-12-10' });
    expect(await db.member.findFirst({ where: { nodeId: id, userId: user.id, duty: 'owner', role: '测试' } })).not.toBeNull();
    const task = await write('/api/tasks', 'POST', { title: `任务-${mode}`, requirementId: id });
    const taskId = String(task.id);
    await write(`/api/tasks/${taskId}`, 'PATCH', { title: `更新-${mode}`, assigneeId: user.id, plannedStartDate: '2026-12-02', dueDate: '2026-12-09' });
    expect(await db.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({ title: `更新-${mode}`, plannedStartDate: '2026-12-02', dueDate: '2026-12-09' });
    expect(await db.member.findFirst({ where: { nodeId: taskId, userId: user.id, duty: 'owner' } })).not.toBeNull();
    await write('/api/requirements/finish', 'POST', { ids: [id], openTasks: mode });
    expect((await db.requirement.findUniqueOrThrow({ where: { id } })).status).toBe('done');
    expect((await db.task.findUniqueOrThrow({ where: { id: taskId } })).status).toBe(mode === 'keep' ? 'todo' : mode === 'cancel' ? 'cancelled' : 'done');
  }
  const batchA = await write('/api/requirements', 'POST', { title: '批量甲' });
  const batchB = await write('/api/requirements', 'POST', { title: '批量乙' });
  await write('/api/requirements/finish', 'POST', { ids: [batchA.id, batchB.id], openTasks: 'done' });
  expect((await db.requirement.findMany({ where: { id: { in: [String(batchA.id), String(batchB.id)] } } })).map(r => r.status)).toEqual(['done', 'done']);
  await write(`/api/requirements/${ids[0]}`, 'PATCH', { status: 'in_progress' });
  expect((await db.requirement.findUniqueOrThrow({ where: { id: ids[0] } })).status).toBe('in_progress');
  const candidates = await request('/api/cleanup-candidates');
  expect(candidates.status).toBe(200);
  expect((await candidates.json() as { requirement: { id: string } }[]).some(c => c.requirement.id === ids[0])).toBe(true);
  await write(`/api/requirements/${ids[0]}/confirm-active`, 'POST', {});
  expect((await (await request('/api/cleanup-candidates')).json() as { requirement: { id: string } }[]).some(c => c.requirement.id === ids[0])).toBe(false);
  await write(`/api/requirements/${ids[0]}`, 'PATCH', { status: 'cancelled', reason: '验收取消' });
  expect((await db.requirement.findUniqueOrThrow({ where: { id: ids[0] } })).status).toBe('cancelled');
  const comment = await write('/api/comments', 'POST', { node: { type: 'requirement', id: ids[0] }, body: '验收评论' });
  expect((await db.comment.findUniqueOrThrow({ where: { id: String(comment.id) } })).body).toBe('验收评论');
  await write('/api/topics/merge', 'POST', { sourceIds: [source.id], targetId: target.id });
  expect((await db.topic.findUniqueOrThrow({ where: { id: String(source.id) } })).mergedIntoId).toBe(target.id);
  expect((await db.requirement.findUniqueOrThrow({ where: { id: ids[0] } })).topicId).toBe(target.id);
  await write(`/api/topics/${target.id}`, 'PATCH', { archived: true });
  expect((await db.topic.findUniqueOrThrow({ where: { id: String(target.id) } })).archived).toBe(true);
  expect(await db.outbox.count({ where: { status: 'pending' } })).toBe(pendingBefore);
});

it('关闭开发登录、输入验证及评论作者权限', async () => {
  const disabled = createApp({ db, config: loadConfig({ AUTH_DEV_LOGIN: 'false' }), im: new NoopAdapter() });
  expect((await disabled.request('/auth/dev-login', { method: 'POST' })).status).toBe(404);
  expect((await request('/api/requirements/no-such-id')).status).toBe(404);
  expect((await request('/api/requirements', 'POST', { title: '长'.repeat(201) })).status).toBe(400);
  expect((await request('/api/tasks', 'POST', { title: '日期', plannedStartDate: '2026-12-10', dueDate: '2026-12-01' })).status).toBe(400);
  const badTool = await request('/api/tools/create_requirement', 'POST', { title: '长'.repeat(201) });
  expect(badTool.status).toBe(400);
  expect(((await badTool.json()) as { error: { message: string } }).error.message).toContain('标题');
  const other = await request('/auth/dev-login', 'POST', { username: '另一用户' }, '');
  const otherCookie = other.headers.get('set-cookie')!.split(';')[0]!;
  const req = await write('/api/requirements', 'POST', { title: '评论权限' });
  const comment = await write('/api/comments', 'POST', { node: { type: 'requirement', id: req.id }, body: '原作者内容' });
  expect((await request(`/api/comments/${comment.id}`, 'PATCH', { body: '越权修改' }, otherCookie)).status).toBe(403);
});
