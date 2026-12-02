// Describe the stable fields agents use to navigate these views. Each DTO can add fields.
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

const text = z.string();
const count = z.number().int().nonnegative();
const named = z.object({ id: text, name: text }).passthrough();
const titled = z.object({ id: text, title: text, status: text }).passthrough();
const item = titled.extend({
  type: text, priority: text, topic: named.nullable(), blocked: z.boolean(),
  plannedStartDate: text.nullable(), dueDate: text.nullable(),
});
const comment = z.object({
  id: text, kind: z.enum(['user', 'system']), node: z.object({ type: text, id: text }).passthrough(),
  body: text, parentId: text.nullable(), createdAt: text, links: z.array(z.object({}).passthrough()),
}).passthrough();

const counters = z.record(count);
const totals = z.object({ total: count, byStatus: counters, byTopic: counters }).passthrough();
const board = totals.extend({
  byNodeType: z.object({ requirement: totals, task: totals }).passthrough(), byPerson: counters.optional(),
  overdue: z.array(item), blocked: z.array(item),
});

function page(row: z.ZodTypeAny) {
  return z.object({
    items: z.array(row), offset: count, limit: count, hasMore: z.boolean(), nextOffset: count.nullable(),
  }).passthrough();
}
function legacyList(row: z.ZodTypeAny) {
  return z.union([z.array(row), page(row)]);
}

const results: Record<string, z.ZodTypeAny> = {
  board_summary: board,
  timeline: z.object({
    requirements: z.array(item), tasks: z.array(item), parentRequirements: z.array(item).optional(),
  }).passthrough(),
  get_activity: page(comment),
  list_requirements: legacyList(item), list_tasks: legacyList(item), list_ideas: legacyList(titled),
  search: z.object({
    topics: z.array(named), ideas: z.array(titled), requirements: z.array(item), tasks: z.array(item), comments: z.array(comment).optional(),
  }).passthrough(),
};

export function toolOutput(name: string): NonNullable<Tool['outputSchema']> {
  const envelope = z.object({
    result: (results[name] ?? z.unknown()).optional(),
    error: z.object({ code: text, message: text }).optional(),
  });
  return { ...toJsonSchemaCompat(envelope), type: 'object', oneOf: [{ required: ['result'] }, { required: ['error'] }] };
}
