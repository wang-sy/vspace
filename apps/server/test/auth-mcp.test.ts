import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openDatabase, type Database } from '@vspace/core';
import { createApp } from '../src/app.js';
let db: Database;
let app: ReturnType<typeof createApp>;
let cookie: string;
beforeEach(async () => {
  db = await openDatabase('sqlite', ':memory:');
  await db.schema.create();
  app = createApp(db, { devLogin: true, production: false });
  const r = await app.request('/auth/dev-login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'Alice' }),
  });
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
});
afterEach(async () => {
  await db.close();
});
const post = (body: unknown, cookieValue?: string) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(cookieValue ? { cookie: cookieValue } : {}) },
  body: JSON.stringify(body),
});
it('runs dynamic registration, PKCE and SDK MCP calls with agent attribution and refresh rotation', async () => {
  const registration = await app.request(
    '/oauth/register',
    post({ client_name: 'Test Agent', redirect_uris: ['http://localhost:8123/callback'] }),
  );
  expect(registration.status).toBe(201);
  const { client_id } = (await registration.json()) as any;
  const verifier = 'a'.repeat(64),
    challenge = createHash('sha256').update(verifier).digest('base64url');
  const query = new URLSearchParams({
    client_id,
    redirect_uri: 'http://localhost:8123/callback',
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state',
    resource: 'http://localhost:8787/mcp',
  });
  const page = await app.request('/oauth/authorize?' + query, { headers: { cookie } });
  expect(page.status).toBe(200);
  const request = (await page.text()).match(/name="request" value="([^"]+)/)![1]!;
  const authorize = await app.request('/oauth/authorize', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request }),
  });
  const url = new URL(authorize.headers.get('location')!);
  expect(url.searchParams.get('state')).toBe('state');
  const tokenRequest = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id,
    code: url.searchParams.get('code')!,
    redirect_uri: 'http://localhost:8123/callback',
    code_verifier: verifier,
  });
  const exchange = await app.request('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokenRequest,
  });
  expect(exchange.status).toBe(200);
  const tokens = (await exchange.json()) as any;
  expect(
    (
      await app.request('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: tokenRequest,
      })
    ).status,
  ).toBe(400);
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8787/mcp'), {
    requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    fetch: async (input, init) => app.fetch(new Request(input, init)),
  });
  const client = new Client({ name: 'Test Agent', version: '1' });
  await client.connect(transport);
  const list = await client.listTools();
  expect(list.tools).toHaveLength(32);
  const tagResult = await client.callTool({
    name: 'create_tag',
    arguments: { input: { name: 'MCP tag' } },
  });
  const tag = JSON.parse((tagResult.content as any)[0].text);
  const create = await client.callTool({
    name: 'create_requirement',
    arguments: { input: { title: 'MCP requirement', tagIds: [tag.id] } },
  });
  expect(create.isError).toBeFalsy();
  const created = JSON.parse((create.content as any)[0].text);
  expect(created.source).toBe('agent:Test Agent');
  const found = await client.callTool({ name: 'get_requirement', arguments: { id: created.id } });
  expect(found.isError).toBeFalsy();
  expect(JSON.parse((found.content as any)[0].text).tags[0].tagId).toBe(tag.id);
  const search = await client.callTool({ name: 'search', arguments: { query: 'MCP requirement' } });
  expect((search.content as any)[0].text).toContain('MCP requirement');
  await client.close();
  const refreshBody = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id,
    refresh_token: tokens.refresh_token,
  });
  expect(
    (
      await app.request('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: refreshBody,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await app.request('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: refreshBody,
      })
    ).status,
  ).toBe(400);
});
it('authorizes a device and revokes its personal token', async () => {
  const start = await app.request('/auth/device/code', { method: 'POST' });
  const device = (await start.json()) as any;
  const poll = () =>
    app.request('/auth/device/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ device_code: device.device_code }),
    });
  expect(((await (await poll()).json()) as any).error).toBe('authorization_pending');
  const page = await app.request('/auth/device?user_code=' + device.user_code, {
    headers: { cookie },
  });
  const csrf = (await page.text()).match(/name="csrf" value="([^"]+)/)![1]!;
  const approve = await app.request('/auth/device', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, user_code: device.user_code }),
  });
  expect(approve.status).toBe(200);
  const token = ((await (await poll()).json()) as any).access_token;
  expect(
    (await app.request('/api/my', { headers: { authorization: 'Bearer ' + token } })).status,
  ).toBe(200);
  expect((await poll()).status).toBe(400);
  const rows = (await (await app.request('/api/tokens', { headers: { cookie } })).json()) as any[];
  expect(rows).toHaveLength(1);
  expect(
    (await app.request('/api/tokens/' + rows[0].id, { method: 'DELETE', headers: { cookie } }))
      .status,
  ).toBe(200);
  expect(
    (await app.request('/api/my', { headers: { authorization: 'Bearer ' + token } })).status,
  ).toBe(401);
});
it('creates and revokes tokens and rejects malformed authorization requests', async () => {
  const create = await app.request('/api/tokens', post({ name: 'integration' }, cookie));
  expect(create.status).toBe(201);
  const { token } = (await create.json()) as any;
  expect(
    (await app.request('/api/my', { headers: { authorization: 'Bearer ' + token } })).status,
  ).toBe(200);
  const list = (await (await app.request('/api/tokens', { headers: { cookie } })).json()) as any[];
  expect(JSON.stringify(list)).not.toContain(token);
  await app.request('/api/tokens/' + list[0].id, { method: 'DELETE', headers: { cookie } });
  expect(
    (await app.request('/api/my', { headers: { authorization: 'Bearer ' + token } })).status,
  ).toBe(401);
  expect(
    (
      await app.request(
        '/oauth/register',
        post({ client_name: 'evil', redirect_uris: ['http://evil.example/callback'] }),
      )
    ).status,
  ).toBe(400);
  expect((await app.request('/mcp')).status).toBe(401);
});

it('checks Feishu state and rejects a different tenant after bootstrap', async () => {
  vi.stubEnv('FEISHU_APP_ID', 'test-app');
  vi.stubEnv('FEISHU_APP_SECRET', 'test-secret');
  vi.stubEnv('FEISHU_TENANT_KEY', '');
  let tenant = 'team-one';
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (url: string | URL | Request) =>
        new Response(
          JSON.stringify(
            String(url).includes('/oauth/token')
              ? { access_token: 'test-access' }
              : {
                  code: 0,
                  data: { open_id: 'member-' + tenant, name: 'Member', tenant_key: tenant },
                },
          ),
          { headers: { 'content-type': 'application/json' } },
        ),
    ),
  );
  try {
    async function login() {
      const start = await app.request('/auth/feishu');
      const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
      const stateCookie = start.headers.get('set-cookie')!.split(';')[0]!;
      return app.request(
        '/auth/feishu/callback?' + new URLSearchParams({ state, code: 'test-code' }),
        { headers: { cookie: stateCookie } },
      );
    }
    expect((await app.request('/auth/feishu/callback?state=wrong&code=code')).status).toBe(400);
    expect((await login()).status).toBe(302);
    tenant = 'team-two';
    expect((await login()).status).toBe(403);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
it('lets the SDK discover OAuth, register, perform PKCE and call MCP', async () => {
  let clientInfo: any,
    tokens: any,
    verifier = '',
    redirect: URL | undefined;
  const provider = {
    redirectUrl: 'http://localhost:8123/callback',
    clientMetadata: {
      client_name: 'SDK OAuth Agent',
      redirect_uris: ['http://localhost:8123/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    clientInformation: () => clientInfo,
    saveClientInformation: (v: any) => {
      clientInfo = v;
    },
    tokens: () => tokens,
    saveTokens: (v: any) => {
      tokens = v;
    },
    redirectToAuthorization: (v: URL) => {
      redirect = v;
    },
    saveCodeVerifier: (v: string) => {
      verifier = v;
    },
    codeVerifier: () => verifier,
  };
  const fetchLocal: typeof fetch = async (input, init) => app.fetch(new Request(input, init));
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8787/mcp'), {
    authProvider: provider,
    fetch: fetchLocal,
  });
  const client = new Client({ name: 'SDK OAuth Agent', version: '1' });
  await expect(client.connect(transport)).rejects.toThrow();
  expect(redirect).toBeDefined();
  const page = await app.request(redirect!.pathname + redirect!.search, { headers: { cookie } });
  expect(page.status).toBe(200);
  const request = (await page.text()).match(/name="request" value="([^"]+)/)![1]!;
  const approve = await app.request('/oauth/authorize', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ request }),
  });
  const code = new URL(approve.headers.get('location')!).searchParams.get('code')!;
  await transport.finishAuth(code);
  const authenticated = new StreamableHTTPClientTransport(new URL('http://localhost:8787/mcp'), {
    authProvider: provider,
    fetch: fetchLocal,
  });
  await client.connect(authenticated);
  const result = await client.callTool({ name: 'get_dashboard', arguments: {} });
  expect(result.isError).toBeFalsy();
  await client.close();
});
