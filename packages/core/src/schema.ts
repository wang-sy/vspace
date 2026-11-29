import { z } from 'zod';
export const nodeKind = z.enum(['topic', 'idea', 'requirement', 'task']);
export const nodeRef = z.object({ kind: nodeKind, id: z.string().min(1) });
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();
export const nodeInput = z
  .object({
    title: z.string().min(1),
    description: z.string().nullable().optional(),
    status: z.string().optional(),
    topicId: z.string().nullable().optional(),
    requirementId: z.string().nullable().optional(),
    type: z.string().optional(),
    priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
    ownerId: z.string().nullable().optional(),
    assigneeId: z.string().nullable().optional(),
    reviewerId: z.string().nullable().optional(),
    participantIds: z.array(z.string()).optional(),
    blocked: z.boolean().optional(),
    blockedReason: z.string().nullable().optional(),
    conclusion: z.string().nullable().optional(),
    chatId: z.string().nullable().optional(),
    planStart: date.optional(),
    planEnd: date.optional(),
    archived: z.boolean().optional(),
    tagIds: z.array(z.string().min(1)).optional(),
    reason: z.string().optional(),
    excludedTaskIds: z.array(z.string()).optional(),
  })
  .strict();
export const nodeUpdate = nodeInput.partial();
export const commentInput = z.object({
  node: nodeRef,
  content: z.string().min(1),
  parentId: z.string().optional(),
  links: z.array(z.string().url()).default([]),
  mentions: z.array(z.string()).default([]),
  decision: z.boolean().default(false),
  decisionAt: z.string().datetime().optional(),
  decisionBy: z.array(z.string()).optional(),
});
export const tagInput = z.object({
  name: z.string().min(1),
  color: z.string().optional(),
  description: z.string().optional(),
});
export const actorSchema = z.object({
  id: z.string().min(1),
  source: z.string().regex(/^(web|agent:.+)$/),
});
export type Actor = z.infer<typeof actorSchema>;
