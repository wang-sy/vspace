import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  Service,
  nodeInput,
  nodeUpdate,
  commentInput,
  tagInput,
  type Database,
} from '@vspace/core';
import { z } from 'zod';

export async function handleMcp(
  request: Request,
  orm: Database,
  userId: string,
  clientName: string,
) {
  const service = new Service(orm);
  const actor = { id: userId, source: `agent:${clientName.slice(0, 100)}` };
  const server = new McpServer({ name: 'VSpace', version: '0.1.0' });
  const id = z.string().min(1);
  const filters = z.record(z.string()).default({});
  const register = <T extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: T,
    fn: (args: z.infer<z.ZodObject<T>>) => Promise<unknown>,
  ) =>
    server.registerTool<z.ZodRawShape, z.ZodRawShape>(
      name,
      { description, inputSchema: schema },
      async (args) => {
        try {
          const result = await fn(z.object(schema).parse(args));
          return { content: [{ type: 'text' as const, text: JSON.stringify(result ?? null) }] };
        } catch (e) {
          return {
            isError: true,
            content: [
              { type: 'text' as const, text: e instanceof Error ? e.message : 'Request failed' },
            ],
          };
        }
      },
    );
  for (const kind of ['topic', 'requirement', 'task', 'idea'] as const) {
    const plural = kind === 'idea' ? 'ideas' : kind + 's';
    register(`list_${plural}`, `列出${kind}，支持领域筛选条件`, { filters }, (a) =>
      service.list(kind, a.filters),
    );
    if (kind === 'topic' || kind === 'requirement' || kind === 'idea')
      register(`get_${kind}`, `获取${kind}详情及上下文`, { id }, (a) => service.get(kind, a.id));
    if (kind !== 'topic') {
      register(`create_${kind}`, `新建${kind}`, { input: nodeInput }, (a) =>
        service.create(kind, a.input, actor),
      );
      register(`update_${kind}`, `更新${kind}字段和状态`, { id, input: nodeUpdate }, (a) =>
        service.update(kind, a.id, a.input, actor),
      );
    }
  }
  register('link', '建立节点双向关联', { leftId: id, rightId: id }, (a) =>
    service.link(a.leftId, a.rightId, actor),
  );
  register('unlink', '解除节点双向关联', { leftId: id, rightId: id }, (a) =>
    service.link(a.leftId, a.rightId, actor, false),
  );
  register('list_tags', '列出标签及使用次数', {}, () => service.tags());
  register('create_tag', '创建标签', { input: tagInput }, (a) => service.tag(a.input, actor));
  register(
    'update_tag',
    '修改或归档标签',
    {
      id,
      input: z
        .object({
          name: z.string().min(1).optional(),
          color: z.string().optional(),
          description: z.string().optional(),
          archived: z.boolean().optional(),
        })
        .strict(),
    },
    (a) => service.updateTag(a.id, a.input, actor),
  );
  register('merge_tags', '合并标签', { id, intoId: id }, (a) =>
    service.mergeTags(a.id, a.intoId, actor),
  );
  register('list_by_tags', '按标签查询内容', { tagIds: z.array(id) }, (a) =>
    service.byTags(a.tagIds),
  );
  register('convert_idea', '将想法转成需求', { id, input: nodeInput }, (a) =>
    service.convertIdea(a.id, a.input, actor),
  );
  register('add_comment', '发表评论、回复或决策', { input: commentInput }, (a) =>
    service.addComment(a.input, actor),
  );
  register('edit_comment', '编辑自己的评论', { id, content: z.string().min(1) }, (a) =>
    service.editComment(a.id, actor, a.content),
  );
  register('retract_comment', '撤回自己的评论', { id }, (a) => service.editComment(a.id, actor));
  register(
    'mark_decision',
    '标记或取代决策',
    {
      id,
      decision: z.boolean().optional(),
      supersededBy: id.optional(),
      decisionAt: z.string().datetime().optional(),
      decisionBy: z.array(id).optional(),
    },
    (a) => service.markDecision(a.id, actor, a),
  );
  register(
    'list_decisions',
    '查询决策记录',
    {
      nodeId: id.optional(),
      topicId: id.optional(),
      tagId: id.optional(),
      decisionBy: id.optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      q: z.string().optional(),
    },
    (a) => service.decisions(a),
  );
  register('get_history', '查询节点变更历史', { id, field: z.string().optional() }, (a) =>
    service.history(a.id, a.field),
  );
  register('get_comment_thread', '查询评论讨论串', { id }, (a) => service.thread(a.id));
  register('resolve_comment', '设置讨论串已解决状态', { id, resolved: z.boolean() }, (a) =>
    service.resolveComment(a.id, a.resolved, actor),
  );
  register('list_my_items', '查看我的待办', { includeClosed: z.boolean().optional() }, (a) =>
    service.myItems(userId, a.includeClosed),
  );
  register('get_dashboard', '查看团队看板', {}, () => service.dashboard(userId));
  register('search', '搜索内容', { query: z.string() }, (a) => service.search(a.query));
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}
