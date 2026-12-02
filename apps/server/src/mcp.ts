// MCP 端点（Streamable HTTP，无状态）：每个请求新建一个 server 和 transport。
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Ctx } from '@vspace/core';
import { Hono } from 'hono';
import { toErrorResponse, type AppEnv, type Deps } from './http.ts';
import { withLabels } from './tools.ts';
import { callTool, toolCatalog } from './tool-registry.ts';

const INSTRUCTIONS = `VSpace 是团队的需求与任务协作空间：Topic（长期方向）→ 需求 → 任务，另有想法池。团队可在本站设置安装工作流 Skill（/downloads/vspace/SKILL.md）。接手团队事项先读原记录，按实际交付和验收推进；只读请求保持只读。
- 先查再写：建需求、任务前用 search / list_requirements 确认没有重复；打标签前用 list_tags 复用已有标签。
- 拿不准归属时不要猜：需求可以不挂 Topic，任务可以不挂需求或 Topic。
- 查看完整清单时，list_requirements、list_tasks、list_ideas 传 withPageInfo:true，再按 nextOffset 翻页。
- 找讨论用 search 的 includeComments:true。看需求和下属任务的讨论可用 get_requirement 的 includeComments:true。讨论和结论写成评论（add_comment）。
- 写周报用 get_activity 按日期查实际动态，必要时包含回复并按 nextOffset 翻页。用 board_summary 查当前计数，用 timeline 看排期。
- 创建记录或发评论时，看输入是否支持 idempotencyKey；为每次独立操作生成唯一键，重试沿用原键和参数。
- 暂停、取消需求必须写原因；改预计上线日期请写原因。
- 用户 ID 可以用 list_users 查，也可以直接写团队内唯一的名字。`;

function buildServer(ctx: Ctx & { deps: Deps }): Server {
  const server = new Server({ name: 'vspace', version: '0.1.0' }, { instructions: INSTRUCTIONS, capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: toolCatalog }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const result = withLabels(await callTool(ctx, params.name, params.arguments ?? {}));
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: { result } };
    } catch (error) {
      const { code, message } = toErrorResponse(error);
      return { isError: true, content: [{ type: 'text', text: message }], structuredContent: { error: { code, message } } };
    }
  });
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
    const server = buildServer({ db: deps.db, actor, deps });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });
  return app;
}
