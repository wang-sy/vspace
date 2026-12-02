// 网页使用的 REST 接口。每个路由只做参数解析，业务都在 @vspace/core。
import * as core from '@vspace/core';
import { chatActionInput, manageNodeChat, withVerifiedChat } from './im/node-chats.ts';
import { Hono } from 'hono';
import { z } from 'zod';
import { ctxOf, HttpError, type AppContext, type AppEnv, type Deps } from './http.ts';

function unwrap(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current = schema;
  for (;;) {
    if (current instanceof z.ZodOptional || current instanceof z.ZodNullable) current = current.unwrap();
    else if (current instanceof z.ZodDefault) current = current.removeDefault();
    else if (current instanceof z.ZodEffects) current = current.innerType();
    else return current;
  }
}

/** 把查询字符串转换成 schema 需要的类型：数组用逗号分隔，布尔用 true/false。 */
export function parseQuery<S extends z.AnyZodObject>(c: AppContext, schema: S): z.infer<S> {
  const raw = c.req.query();
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) {
    const value = raw[key];
    if (value === undefined || value === '') continue;
    const inner = unwrap(field);
    if (inner instanceof z.ZodArray) out[key] = value.split(',').filter(Boolean);
    else if (inner instanceof z.ZodBoolean) out[key] = value === 'true' || value === '1';
    else if (inner instanceof z.ZodNumber) out[key] = Number(value);
    else out[key] = value;
  }
  return schema.parse(out);
}

async function body<S extends z.ZodTypeAny>(c: AppContext, schema: S): Promise<z.infer<S>> {
  const json: unknown = await c.req.json().catch(() => {
    throw new HttpError(400, 'invalid', '请求体不是合法的 JSON');
  });
  return schema.parse(json);
}

/** 路径里的 id 合并进请求体。 */
async function bodyWithId<S extends z.AnyZodObject>(c: AppContext, schema: S): Promise<z.infer<S>> {
  const json = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  return schema.parse({ ...json, id: c.req.param('id') });
}

export function apiRoutes(deps: Deps) {
  const app = new Hono<AppEnv>();
  const ctx = (c: AppContext) => ctxOf(c, deps.db);

  for (const [path, type] of [['topics', 'topic'], ['requirements', 'requirement'], ['tasks', 'task']] as const) {
    app.post('/' + path + '/:id/chat', async (c) => {
      const action = await body(c, chatActionInput);
      return c.json(await manageNodeChat(deps, ctx(c), { type, id: c.req.param('id')! }, action));
    });
  }

  // ---------- 我 ----------
  app.get('/me', async (c) => c.json(await core.getMe(ctx(c))));
  app.patch('/me', async (c) => c.json(await core.updateSettings(ctx(c), await body(c, core.updateSettingsInput))));
  app.get('/me/items', async (c) => c.json(await core.myItems(ctx(c))));
  app.get('/member-roles', async (c) => {
    const rows = await deps.db.member.findMany({ where: { role: { not: null } }, select: { role: true }, distinct: ['role'] });
    return c.json(rows.flatMap((r) => r.role ? [r.role] : []));
  });
  app.get('/users', async (c) => c.json(await core.listUsers(ctx(c), parseQuery(c, core.listUsersInput))));

  // ---------- Topic ----------
  app.get('/topics', async (c) =>
    c.json(await core.listTopics(ctx(c), parseQuery(c, z.object({ includeArchived: z.boolean().optional() })))),
  );
  app.post('/topics', async (c) => c.json(await core.createTopic(ctx(c), await withVerifiedChat(deps, await body(c, core.createTopicInput))), 201));
  app.post('/topics/merge', async (c) => c.json(await core.mergeTopics(ctx(c), await body(c, core.mergeTopicsInput))));
  app.get('/topics/:id/merge-preview', async (c) => {
    ctx(c);
    return c.json({ requirements: await deps.db.requirement.count({ where: { topicId: c.req.param('id') } }) });
  });
  app.get('/topics/:id', async (c) => c.json(await core.getTopic(ctx(c), c.req.param('id'))));
  app.patch('/topics/:id', async (c) => c.json(await core.updateTopic(ctx(c), await withVerifiedChat(deps, await bodyWithId(c, core.updateTopicInput)))));

  // ---------- 概览、动态、搜索 ----------
  app.get('/overview', async (c) =>
    c.json(await core.overview(ctx(c), parseQuery(c, z.object({ topicId: z.string().optional(), groupBy: z.enum(['member']).optional() })))),
  );
  app.get('/aggregate', async (c) => c.json(await core.aggregate(ctx(c), parseQuery(c, core.aggregateInput))));
  app.get('/activity', async (c) => c.json(await core.activity(ctx(c), parseQuery(c, core.activityInput))));
  app.get('/search', async (c) => c.json(await core.search(ctx(c), parseQuery(c, core.searchInput))));

  // ---------- 想法 ----------
  app.get('/ideas', async (c) => c.json(await core.listIdeas(ctx(c), parseQuery(c, core.listIdeasInput))));
  app.post('/ideas', async (c) => c.json(await core.createIdea(ctx(c), await body(c, core.createIdeaInput)), 201));
  app.get('/ideas/:id', async (c) => c.json(await core.getIdea(ctx(c), c.req.param('id'))));
  app.patch('/ideas/:id', async (c) => c.json(await core.updateIdea(ctx(c), await bodyWithId(c, core.updateIdeaInput))));
  app.post('/ideas/:id/convert', async (c) =>
    c.json(await core.convertIdea(ctx(c), await bodyWithId(c, core.convertIdeaInput))),
  );

  // ---------- 需求 ----------
  app.get('/requirements', async (c) =>
    c.json(await core.listRequirements(ctx(c), parseQuery(c, core.listRequirementsInput))),
  );
  app.post('/requirements/finish', async (c) => c.json(await core.finishRequirements(ctx(c), await body(c, core.finishRequirementsInput.extend({ openTasks: z.enum(['done', 'cancel', 'keep']) })))));
  app.post('/requirements/:id/confirm-active', async (c) => c.json(await core.confirmRequirementActive(ctx(c), c.req.param('id'))));
  app.get('/cleanup-candidates', async (c) => c.json(await core.listCleanupCandidates(ctx(c), parseQuery(c, z.object({ topicId: z.string().optional() })))));
  app.post('/requirements', async (c) =>
    c.json(await core.createRequirement(ctx(c), await withVerifiedChat(deps, await body(c, core.createRequirementInput))), 201),
  );
  app.get('/requirements/:id', async (c) => c.json(await core.getRequirement(ctx(c), c.req.param('id'))));
  app.patch('/requirements/:id', async (c) =>
    c.json(await core.updateRequirement(ctx(c), await withVerifiedChat(deps, await bodyWithId(c, core.updateRequirementInput)))),
  );

  // ---------- 任务 ----------
  app.get('/tasks', async (c) => c.json(await core.listTasks(ctx(c), parseQuery(c, core.listTasksInput))));
  app.post('/tasks', async (c) => c.json(await core.createTask(ctx(c), await withVerifiedChat(deps, await body(c, core.createTaskInput))), 201));
  app.get('/tasks/:id', async (c) => c.json(await core.getTask(ctx(c), c.req.param('id'))));
  app.patch('/tasks/:id', async (c) => c.json(await core.updateTask(ctx(c), await withVerifiedChat(deps, await bodyWithId(c, core.updateTaskInput)))));

  app.post('/members/change', async (c) => {
    await core.changeMember(ctx(c), await body(c, core.changeMemberInput));
    return c.json({ ok: true });
  });

  // ---------- 关联 ----------
  app.post('/links', async (c) => {
    await core.link(ctx(c), await body(c, core.linkInput));
    return c.json({ ok: true });
  });
  app.post('/links/remove', async (c) => {
    await core.unlink(ctx(c), await body(c, core.linkInput));
    return c.json({ ok: true });
  });

  // ---------- 标签 ----------
  app.get('/tags', async (c) => c.json(await core.listTags(ctx(c), parseQuery(c, core.listTagsInput))));
  app.post('/tags', async (c) => c.json(await core.createTag(ctx(c), await body(c, core.createTagInput)), 201));
  app.post('/tags/merge', async (c) => c.json(await core.mergeTags(ctx(c), await body(c, core.mergeTagsInput))));
  app.patch('/tags/:id', async (c) => c.json(await core.updateTag(ctx(c), await bodyWithId(c, core.updateTagInput))));
  app.get('/tags/:id/history', async (c) => c.json(await core.tagHistory(ctx(c), c.req.param('id'))));
  app.get('/tags/:id/items', async (c) =>
    c.json(
      await core.listByTags(ctx(c), {
        tags: [c.req.param('id')],
        includeClosed: c.req.query('includeClosed') === 'true',
      }),
    ),
  );

  // ---------- 评论 ----------
  const nodeQuery = z.object({
    type: core.nodeTypeSchema,
    id: z.string().min(1),
    field: z.string().optional(),
  });
  app.get('/comments', async (c) => {
    const q = parseQuery(c, nodeQuery);
    return c.json(await core.listComments(ctx(c), { node: { type: q.type, id: q.id } }));
  });
  app.get('/history', async (c) => {
    const q = parseQuery(c, nodeQuery);
    return c.json(await core.history(ctx(c), { node: { type: q.type, id: q.id }, field: q.field }));
  });
  app.post('/comments', async (c) => c.json(await core.addComment(ctx(c), await body(c, core.addCommentInput)), 201));
  app.patch('/comments/:id', async (c) =>
    c.json(await core.editComment(ctx(c), await bodyWithId(c, core.editCommentInput))),
  );
  app.get('/comments/:id', async (c) => c.json(await core.getCommentThread(ctx(c), c.req.param('id'))));
  app.get('/comments/:id/versions', async (c) => c.json(await core.commentVersions(ctx(c), c.req.param('id'))));
  app.post('/comments/:id/retract', async (c) => c.json(await core.retractComment(ctx(c), c.req.param('id'))));
  app.post('/comments/:id/resolve', async (c) => {
    const { resolved } = await body(c, z.object({ resolved: z.boolean() }));
    return c.json(await core.resolveComment(ctx(c), c.req.param('id'), resolved));
  });

  return app;
}
