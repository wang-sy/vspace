import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import type { Ctx } from '@vspace/core';
import { z } from 'zod';
import { sha256 } from './auth/crypto.ts';
import { HttpError, type Deps } from './http.ts';
import { tools } from './tools.ts';
import { toolOutput } from './tool-outputs.ts';

const keyedTools = new Set(['create_topic', 'create_idea', 'create_requirement', 'create_task', 'convert_idea', 'add_comment', 'create_tag']);
const keySchema = z.string().trim().min(1).max(128).optional()
  .describe('同一次写入及重试使用相同的唯一键。同一用户、工具和键返回原资源的当前详情，不能换用其他参数。');

const req = { type: 'requirement', id: '<需求ID>' };
const task = { type: 'task', id: '<任务ID>' };
const examples: Record<string, Record<string, unknown>> = {
  search: { query: '登录' },
  board_summary: { unfinished: true },
  timeline: { includeTasks: true },
  manage_node_chat: { nodeType: 'task', id: task.id, action: 'create' },
  create_topic: { name: '账号体验' }, update_topic: { id: '<Topic ID>', description: '统一登录与找回账号' },
  merge_topics: { sourceIds: ['<来源Topic ID>'], targetId: '<目标Topic ID>' },
  create_idea: { title: '在登录页提供进度提示' }, update_idea: { id: '<想法ID>', status: 'discussing' },
  convert_idea: { id: '<想法ID>', requirements: [{ title: '登录进度提示' }] },
  create_requirement: { title: '优化登录流程', priority: 'P1' },
  update_requirement: { id: req.id, status: 'in_progress' }, finish_requirements: { ids: [req.id], openTasks: 'keep' },
  create_task: { title: '补充登录用例', requirementId: req.id },
  update_task: { id: task.id, status: 'to_review' },
  change_member: { node: task, user: '<用户ID>', duty: 'reviewer', action: 'add' },
  link: { a: req, b: task }, unlink: { a: req, b: task },
  create_tag: { name: '登录体验' }, update_tag: { id: '<标签ID>', description: '登录和账号体验' },
  merge_tags: { sourceId: '<来源标签ID>', targetId: '<目标标签ID>' }, list_by_tags: { tags: ['登录体验'] },
  add_comment: { node: req, body: '测试已通过，等待验收。' }, edit_comment: { id: '<评论ID>', body: '补充验收结果。' },
  resolve_comment: { id: '<评论ID>', resolved: true }, list_comments: { node: req }, get_history: { node: req, field: 'status' },
  update_my_settings: { timezone: 'Asia/Shanghai' },
};

const entries = tools.map(tool => {
  const schema = keyedTools.has(tool.name) ? tool.input.extend({ idempotencyKey: keySchema }) : tool.input;
  const onlyId = 'id' in tool.input.shape;
  const example = examples[tool.name] ?? (onlyId ? { id: '<资源ID>' } : {});
  const readOnlyHint = /^(get_|list_|preview_)/.test(tool.name) && tool.name !== 'list_comments' ||
    ['board_summary', 'timeline', 'search'].includes(tool.name);
  const annotations = { readOnlyHint, openWorldHint: tool.name === 'manage_node_chat' || 'chatId' in tool.input.shape };
  const inputSchema: McpTool['inputSchema'] = { ...toJsonSchemaCompat(schema), type: 'object', examples: [example] };
  const description = { name: tool.name, description: tool.description, inputSchema, outputSchema: toolOutput(tool.name), annotations };
  return { tool, schema, description, example };
});

const byName = new Map(entries.map(entry => [entry.tool.name, entry]));
export const toolCatalog = entries.map(({ description, example }) => ({ ...description, example }));

// All tool input objects have a closed shape. Zod 3 strips unrecognized keys in nested
// objects by default; report the exact path before running the business operation.
function checkKeys(raw: unknown, parsed: unknown, path = ''): void {
  if (!raw || typeof raw !== 'object' || !parsed || typeof parsed !== 'object') return;
  for (const [key, value] of Object.entries(raw)) {
    const field = path ? path + '.' + key : key;
    if (!Object.hasOwn(parsed, key)) throw new HttpError(400, 'invalid', '未知参数：' + field);
    checkKeys(value, (parsed as Record<string, unknown>)[key], field);
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, canonical(item)]));
}

export async function callTool(ctx: Ctx & { deps: Deps }, name: string, raw: unknown) {
  const entry = byName.get(name);
  if (!entry) throw new HttpError(404, 'not_found', '没有这个工具：' + name);
  const parsed = entry.schema.parse(raw) as Record<string, unknown>;
  checkKeys(raw, parsed);
  const { idempotencyKey, ...input } = parsed;
  if (typeof idempotencyKey === 'string') {
    const inputHash = sha256(JSON.stringify(canonical(input)));
    ctx = { ...ctx, idempotency: { tool: name, key: idempotencyKey, inputHash } };
  }
  return entry.tool.run(ctx, input);
}
