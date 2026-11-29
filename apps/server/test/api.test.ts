import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase, type Database } from '../../../packages/core/src/index.js';
import { createApp } from '../src/app.js';
let orm: Database;
beforeEach(async () => {
  orm = await openDatabase('sqlite', ':memory:');
  await orm.schema.create();
});
afterEach(async () => {
  await orm.close();
});
it('requires login and supports create and read', async () => {
  const app = createApp(orm, { devLogin: true, production: false });
  expect((await app.request('/api/requirement')).status).toBe(401);
  const login = await app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'Alice' }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const create = await app.request('/api/requirement', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'R' }),
  });
  expect(create.status).toBe(201);
  const body = (await create.json()) as { id: string };
  expect((await app.request('/api/requirement/' + body.id, { headers: { cookie } })).status).toBe(
    200,
  );
});
it('lets developers sign in as a seeded team member', async () => {
  await orm.client.user.create({ data: { id: 'seed-user', imId: 'example:林夏', name: '林夏' } });
  const app = createApp(orm, { devLogin: true, production: false });
  const members = await app.request('/auth/dev-users');
  expect(await members.json()).toEqual([{ id: 'seed-user', name: '林夏' }]);
  const login = await app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: '林夏' }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const status = await app.request('/auth/status', { headers: { cookie } });
  expect(await status.json()).toMatchObject({ id: 'seed-user' });
  expect(await orm.client.user.count()).toBe(1);
  const disabled = createApp(orm, { devLogin: false, production: false });
  expect((await disabled.request('/auth/dev-users')).status).toBe(404);
});
it('forbids dev login in production', () => {
  expect(() => createApp(orm, { devLogin: true, production: true })).toThrow();
});
it('exercises collaboration endpoints through authenticated REST', async () => {
  const app = createApp(orm, { devLogin: true, production: false });
  const login = await app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'Alice' }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  async function call(path: string, method = 'GET', body?: unknown, status = 200): Promise<any> {
    const response = await app.request(path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, path).toBe(status);
    return response.json();
  }
  const idea = await call('/api/idea', 'POST', { title: 'idea' }, 201);
  const req = await call(`/api/ideas/${idea.id}/convert`, 'POST', { title: 'requirement' }, 201);
  const task = await call('/api/task', 'POST', { title: 'task', requirementId: req.id }, 201);
  await call(`/api/task/${task.id}`, 'PATCH', { status: '进行中' });
  expect((await call(`/api/requirement/${req.id}`)).node.status).toBe('进行中');
  expect(await call('/api/requirement?topicId=无')).toHaveLength(1);
  const tag = await call('/api/tags', 'POST', { name: 'tag' }, 201);
  const other = await call('/api/tags', 'POST', { name: 'other' }, 201);
  await call(`/api/nodes/${req.id}/tags`, 'POST', { tagId: tag.id });
  await call(`/api/tags/${tag.id}`, 'PATCH', { name: 'renamed' });
  expect(await call(`/api/tags/${tag.id}/history`)).toHaveLength(2);
  await call(`/api/tags/${tag.id}/merge`, 'POST', { intoId: other.id });
  expect(await call(`/api/by-tags?tag=${other.id}`)).toHaveLength(1);
  const c = await call(
    '/api/comments',
    'POST',
    { node: { kind: 'requirement', id: req.id }, content: 'initial' },
    201,
  );
  await call(`/api/comments/${c.id}`, 'PATCH', { content: 'edited' });
  expect(await call(`/api/comments/${c.id}/versions`)).toHaveLength(1);
  await call(`/api/comments/${c.id}/decision`, 'POST', { decision: true });
  await call(`/api/comments/${c.id}/resolve`, 'POST', { resolved: true });
  expect(await call(`/api/comments/${c.id}/thread`)).toHaveLength(1);
  expect(await call('/api/decisions')).toHaveLength(1);
  await call(`/api/comments/${c.id}/retract`, 'POST');
  await call('/api/links', 'POST', { leftId: idea.id, rightId: req.id });
  await call('/api/links', 'POST', { leftId: idea.id, rightId: req.id, active: false });
  expect(await call(`/api/nodes/${req.id}/history?field=link`)).toHaveLength(2);
  expect((await call('/api/dashboard')).team).toBeTruthy();
  expect((await call('/api/my')).ideas).toHaveLength(1);
  expect(await call('/api/search?q=requirement')).toHaveLength(1);
  expect((await call('/api/tags')).length).toBe(2);
});
it('persists validated personal settings for the signed-in user', async () => {
  const app = createApp(orm, { devLogin: true, production: false });
  const login = await app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'Alice' }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const headers = { cookie, 'content-type': 'application/json' };
  const updated = await app.request('/api/preferences', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ timezone: 'Europe/London', notificationsEnabled: false }),
  });
  expect(updated.status).toBe(200);
  expect(await (await app.request('/api/preferences', { headers })).json()).toEqual({
    timezone: 'Europe/London',
    notificationsEnabled: false,
  });
  expect(
    (
      await app.request('/api/preferences', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ timezone: 'bad-zone', notificationsEnabled: true }),
      })
    ).status,
  ).toBe(400);
});
it('records personal token usage without exposing the secret in its listing', async () => {
  const app = createApp(orm, { devLogin: true, production: false });
  const login = await app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'Alice' }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const created = await app.request('/api/tokens', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'test' }),
  });
  const { token } = (await created.json()) as { token: string };
  expect(
    (await app.request('/auth/me', { headers: { authorization: `Bearer ${token}` } })).status,
  ).toBe(200);
  const listing = JSON.stringify(
    await (await app.request('/api/tokens', { headers: { cookie } })).json(),
  );
  expect(listing).toContain('lastUsedAt');
  expect(listing).not.toContain(token);
});
