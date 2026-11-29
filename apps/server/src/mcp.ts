// MCP 端点（Streamable HTTP，无状态）：每个请求新建一个 server 和 transport。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Ctx } from '@vspace/core';
import { Hono } from 'hono';
import { toErrorResponse, type AppEnv, type Deps } from './http.ts';
import { tools, withLabels } from './tools.ts';

const INSTRUCTIONS = `VSpace 是团队的需求与任务协作空间：Topic（长期方向）→ 需求 → 任务，另有想法池。
- 先查再写：建需求、任务前用 search / list_requirements 确认没有重复；打标签前用 list_tags 复用已有标签。
- 拿不准归属时不要猜：需求可以不挂 Topic，任务可以不挂需求或 Topic。
- 讨论和结论写成评论（add_comment），定下来的事标记为决策（isDecision 或 mark_decision）。
- 暂停、取消需求必须写原因；改预计上线日期请写原因。
- 用户 ID 可以用 list_users 查，也可以直接写团队内唯一的名字。`;

function buildServer(ctx: Ctx): McpServer {
  const server = new McpServer({ name: 'vspace', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  for (const t of tools) {
    server.registerTool(t.name, { description: t.description, inputSchema: t.input.shape }, async (args: unknown) => {
      try {
        const result = await t.run(ctx, args ?? {});
        return { content: [{ type: 'text' as const, text: JSON.stringify(withLabels(result), null, 2) }] };
      } catch (error) {
        const { message } = toErrorResponse(error);
        return { isError: true, content: [{ type: 'text' as const, text: message }] };
      }
    });
  }
  return server;
}

export function mcpRoutes(deps: Deps) {
  const app = new Hono<AppEnv>();
  app.all('/mcp', async (c) => {
    const actor = c.get('actor');
    if (!actor || actor.via === 'web') {
      return c.json({ error: 'unauthorized', error_description: '需要 Bearer 访问令牌' }, 401, {
        'WWW-Authenticate': `Bearer resource_metadata="${deps.config.publicUrl}/.well-known/oauth-protected-resource"`,
      });
    }
    const server = buildServer({ db: deps.db, actor });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });
  return app;
}
