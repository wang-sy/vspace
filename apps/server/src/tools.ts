// Agent 能力的唯一定义：MCP 工具和 CLI（POST /api/tools/:name）都从这里取。
import * as core from '@vspace/core';
import type { Ctx } from '@vspace/core';
import { z } from 'zod';
import type { Deps } from './http.ts';
import { manageNodeChat, nodeChatToolInput, withVerifiedChat } from './im/node-chats.ts';
type ToolCtx = Ctx & { deps: Deps };

export interface Tool {
  name: string;
  description: string;
  input: z.AnyZodObject;
  run(ctx: ToolCtx, input: unknown): Promise<unknown>;
}

function tool<S extends z.AnyZodObject>(
  name: string,
  description: string,
  input: S,
  run: (ctx: ToolCtx, input: z.infer<S>) => Promise<unknown>,
): Tool {
  return { name, description, input, run: (ctx, raw) => run(ctx, input.parse(raw)) };
}

const byId = (what: string) => z.object({ id: z.string().min(1).describe(`${what} ID`) });
const withPageInfo = z.boolean().optional().describe('true 返回 items、offset、limit、hasMore、nextOffset；不传则返回当前页数组。');

export const tools: Tool[] = [
  tool('manage_node_chat', '为 Topic、需求或任务创建飞书群并邀请相关成员，已有群时同步成员；bind 绑定已有群或用 null 解除。', nodeChatToolInput,
    (ctx, { nodeType, id, ...action }) => manageNodeChat(ctx.deps, ctx, { type: nodeType, id }, action)),
  // ---------- 看全局 ----------
  tool('board_summary', '按状态、Topic 统计事项，返回逾期和阻塞明细。默认合计需求与任务，byNodeType 分别列出两类计数。复现网页需求看板请传 includeTasks:false。', core.aggregateInput.omit({includeActivityDates: true}), (ctx, input) => core.boardSummary(ctx, input)),
  tool('timeline', '默认按存续区间查询需求。dateMode:gantt 按甘特图的计划和实际活动匹配日期，默认隐藏已关闭事项，可传 includeClosed:true。includeTasks:true 同时返回任务；parentRequirements 是补充的父项上下文。', core.aggregateInput.omit({includePersonSummary: true}), (ctx, input) => core.aggregate(ctx, input)),
  tool(
    'get_dashboard',
    '团队概览默认以事项进展为主，附未完成任务供展示跟进者；仅明确指定 groupBy=member 才返回按成员聚合的视图。传 topicId 只看某个 Topic。',
    z.object({ topicId: z.string().optional().describe('Topic ID；不传看全部'), groupBy: z.enum(['member']).optional().describe('仅明确需要按成员查看时传 member') }),
    (ctx, input) => core.overview(ctx, input),
  ),
  tool(
    'list_my_items',
    '我的待办：等我验收的任务、我在做的任务、我负责的需求、我被卡住的事项、@我的评论、我提的想法。',
    z.object({}),
    (ctx) => core.myItems(ctx),
  ),
  tool(
    'search',
    '按关键词搜索事项标题、描述和想法结论。includeComments:true 也搜索可见的用户评论正文（含回复）。offset、limit 分别作用于每类结果。',
    core.searchInput.extend({ includeComments: z.boolean().optional() }),
    async (ctx, { includeComments, ...input }) => {
      const [items, comments] = await Promise.all([
        core.search(ctx, input),
        includeComments ? core.searchCommentBodies(ctx, input) : undefined,
      ]);
      return comments ? { ...items, comments } : items;
    },
  ),
  tool('get_activity', '读取全团队或指定 Topic 的近期动态，从新到旧。from/to 是本人时区的日期；includeReplies:true 同时列出回复。按 nextOffset 翻页。', core.activityInput,
    (ctx, input) => core.pageItems(page => core.activity(ctx, page), input, 50)),
  tool('get_me', '查看当前授权账号、时区和飞书通知偏好。', z.object({}), (ctx) => core.getMe(ctx)),
  tool('update_my_settings', '更新当前账号的时区或飞书通知偏好，返回更新后的本人资料。', core.updateSettingsInput,
    (ctx, input) => core.updateSettings(ctx, input)),
  tool('list_member_roles', '列出团队实际使用的职能名称，可用于成员或看板筛选。', z.object({}), ctx => core.listMemberRoles(ctx)),
  tool('list_users', '列出团队成员，用于查用户 ID。', core.listUsersInput, (ctx, input) =>
    core.listUsers(ctx, input),
  ),

  // ---------- Topic ----------
  tool('list_topics', '列出所有 Topic（长期方向）及其进行中需求数、阻塞数、未完成任务数。', z.object({ includeArchived: z.boolean().optional() }), (ctx, input) =>
    core.listTopics(ctx, input),
  ),
  tool('get_topic', '查看一个 Topic 的详情。', byId('Topic'), (ctx, input) => core.getTopic(ctx, input.id)),
  tool('create_topic', '创建一个团队协作方向，可指定负责人和描述。', core.createTopicInput,
    async (ctx, input) => core.createTopic(ctx, await withVerifiedChat(ctx.deps, input))),
  tool('update_topic', '修改 Topic 名称、说明、负责人或群。archived:true 归档，false 恢复。', core.updateTopicInput,
    async (ctx, input) => core.updateTopic(ctx, await withVerifiedChat(ctx.deps, input))),
  tool('preview_topic_merge', '查看一个来源 Topic 合并时会移动的需求数、独立任务数及随需求迁移的子任务数。', byId('来源 Topic'),
    (ctx, input) => core.previewTopicMerge(ctx, input.id)),
  tool('merge_topics', '将来源 Topic 的需求和独立任务迁入目标 Topic，归档来源，不发送逐条通知。', core.mergeTopicsInput, (ctx, input) => core.mergeTopics(ctx, input)),

  // ---------- 想法 ----------
  tool('list_ideas', '列出想法。默认不含已转需求和已关闭的。完整遍历请传 withPageInfo:true 并按 nextOffset 翻页。', core.listIdeasInput.extend({ withPageInfo }), (ctx, { withPageInfo, ...input }) =>
    withPageInfo ? core.pageItems(page => core.listIdeas(ctx, page), input) : core.listIdeas(ctx, input),
  ),
  tool('get_idea', '查看想法详情（含结论、转出的需求）。评论用 list_comments 查。', byId('想法'), (ctx, input) =>
    core.getIdea(ctx, input.id),
  ),
  tool('create_idea', '提一个想法到想法池。还没想清楚要不要做的事放这里。', core.createIdeaInput, (ctx, input) =>
    core.createIdea(ctx, input),
  ),
  tool(
    'update_idea',
    '更新想法：标题、描述、标签、状态、结论。状态改为已有结论或已关闭时要写结论。',
    core.updateIdeaInput,
    (ctx, input) => core.updateIdea(ctx, input),
  ),
  tool(
    'convert_idea',
    '把想法转成一个或多个需求；想法状态变为已转需求，并与新需求互相关联。Topic 可以不填。',
    core.convertIdeaInput,
    (ctx, input) => core.convertIdea(ctx, input),
  ),

  // ---------- 需求 ----------
  tool(
    'list_requirements',
    '列出需求。按 Topic（none 表示未归类）、状态、类型、优先级、成员、标签、阻塞和预计上线日期筛选。默认仅未结束项，每页最多 200 条。完整遍历请传 withPageInfo:true 并按 nextOffset 翻页。',
    core.listRequirementsInput.extend({ withPageInfo }),
    (ctx, { withPageInfo, ...input }) => withPageInfo ? core.pageItems(page => core.listRequirements(ctx, page), input) : core.listRequirements(ctx, input),
  ),
  tool(
    'get_requirement',
    '查看需求、子任务、状态历史和关联项。includeComments:true 同时返回需求及其子任务的讨论与链接，不改变已读状态。',
    byId('需求').extend({ includeComments: z.boolean().optional() }),
    async (ctx, { id, includeComments }) => {
      const detail = await core.getRequirement(ctx, id);
      if (!includeComments) return detail;
      const comments = await core.listComments(ctx, { node: { type: 'requirement', id }, markRead: false });
      return { ...detail, comments };
    },
  ),
  tool('finish_requirements', '批量完成需求；openTasks 可选 done、cancel 或 keep，默认 keep 并提示保留的未完成任务。', core.finishRequirementsInput, (ctx, input) => core.finishRequirements(ctx, input)),
  tool('list_cleanup_candidates', '列出待收尾需求和命中原因，可按 Topic 筛选。', z.object({ topicId: z.string().optional() }), (ctx, input) => core.listCleanupCandidates(ctx, input)),
  tool('confirm_requirement_active', '确认需求仍在推进并留下记录，14 天内不再列入待收尾候选。', byId('需求'),
    (ctx, input) => core.confirmRequirementActive(ctx, input.id)),
  tool('create_requirement', '新建需求。Topic 拿不准可以不填，留在未归类。', core.createRequirementInput, async (ctx, input) =>
    core.createRequirement(ctx, await withVerifiedChat(ctx.deps, input)),
  ),
  tool(
    'update_requirement',
    '更新需求：任何字段、状态、阻塞。完成时 openTasks 可为 done、cancel、keep；默认 keep，未完成任务会在结果中保留。暂停和取消必须写原因。',
    core.updateRequirementInput,
    async (ctx, input) => {
      await withVerifiedChat(ctx.deps, input);
      const requirement = await core.updateRequirement(ctx, input.status === 'done' ? { ...input, openTasks: input.openTasks ?? 'keep' } : input);
      const open = requirement.tasks.filter((task) => !['done', 'cancelled'].includes(task.status)).length;
      return input.status === 'done' && open > 0
        ? { ...requirement, warning: `该需求仍有 ${open} 个未完成任务` }
        : requirement;
    },
  ),

  // ---------- 任务 ----------
  tool(
    'list_tasks',
    '列出任务。按需求、Topic（none 表示不挂）、执行人、验收人、状态、类型、标签和阻塞筛选。默认仅未结束项，每页最多 200 条。完整遍历请传 withPageInfo:true 并按 nextOffset 翻页。',
    core.listTasksInput.extend({ withPageInfo }),
    (ctx, { withPageInfo, ...input }) => withPageInfo ? core.pageItems(page => core.listTasks(ctx, page), input) : core.listTasks(ctx, input),
  ),
  tool('get_task', '查看任务详情。', byId('任务'), (ctx, input) => core.getTask(ctx, input.id)),
  tool(
    'create_task',
    '新建任务。可以挂在需求下、直接挂在 Topic 下，或都不挂。零碎事直接建任务，不必先建需求。',
    core.createTaskInput,
    async (ctx, input) => core.createTask(ctx, await withVerifiedChat(ctx.deps, input)),
  ),
  tool(
    'update_task',
    '更新任务：任何字段、状态、阻塞。任务提交验收（to_review）会通知验收人；需求状态会随任务自动推进。',
    core.updateTaskInput,
    async (ctx, input) => core.updateTask(ctx, await withVerifiedChat(ctx.deps, input)),
  ),

  tool('change_member', '添加、移除或修改需求/任务成员，返回更新后的成员列表。owner 为负责人或执行人，reviewer 为任务验收人，member 为关联人；role 是自由填写的职能名称。', core.changeMemberInput,
    (ctx, input) => core.changeMember(ctx, input)),

  // ---------- 关联 ----------
  tool('link', '把两个节点互相关联（双向）。', core.linkInput, async (ctx, input) => {
    await core.link(ctx, input);
    return { ok: true, linked: true, a: input.a, b: input.b };
  }),
  tool('unlink', '解除两个节点的关联。', core.linkInput, async (ctx, input) => {
    await core.unlink(ctx, input);
    return { ok: true, linked: false, a: input.a, b: input.b };
  }),

  // ---------- 标签 ----------
  tool('list_tags', '列出标签及使用次数。打标签前先查，尽量复用已有标签。', core.listTagsInput, (ctx, input) =>
    core.listTags(ctx, input),
  ),
  tool('create_tag', '新建标签。', core.createTagInput, (ctx, input) => core.createTag(ctx, input)),
  tool('get_tag_history', '按时间倒序查看标签的创建、编辑、归档和合并记录。', byId('标签'), (ctx, input) => core.tagHistory(ctx, input.id)),
  tool('update_tag', '修改标签名称、颜色、说明，或归档。', core.updateTagInput, (ctx, input) =>
    core.updateTag(ctx, input),
  ),
  tool('merge_tags', '把一个标签合并到另一个：所有打了来源标签的条目改为目标标签，来源标签归档。', core.mergeTagsInput, (ctx, input) =>
    core.mergeTags(ctx, input),
  ),
  tool('list_by_tags', '列出同时带有这些标签的想法、需求、任务。', core.listByTagsInput, (ctx, input) =>
    core.listByTags(ctx, input),
  ),

  // ---------- 评论 ----------
  tool(
    'list_comments',
    '按时间正序列出节点的评论、回复和变更记录。需求含其子任务讨论。默认保留未读，仅 markRead:true 标记本人已查看。',
    core.listCommentsInput,
    (ctx, input) => core.listComments(ctx, { ...input, markRead: input.markRead ?? false }),
  ),
  tool('list_comment_versions', '按时间倒序读取评论编辑前的版本。受限历史来源不开放原文。', byId('评论'),
    (ctx, input) => core.commentVersions(ctx, input.id)),
  tool(
    'add_comment',
    '在想法、需求、任务或 Topic 下评论，或回复某条评论。可以 @人、附链接。',
    core.addCommentInput,
    (ctx, input) => core.addComment(ctx, input),
  ),
  tool('edit_comment', '编辑自己的评论，保留历史版本。', core.editCommentInput, (ctx, input) =>
    core.editComment(ctx, input),
  ),
  tool('retract_comment', '撤回自己的评论。', byId('评论'), (ctx, input) => core.retractComment(ctx, input.id)),
  tool(
    'resolve_comment',
    '把一条顶层评论的讨论标记为已解决或重新打开。',
    z.object({ id: z.string().min(1), resolved: z.boolean() }),
    (ctx, input) => core.resolveComment(ctx, input.id, input.resolved),
  ),
  tool('get_comment_thread', '查看一条评论及其全部回复。', byId('评论'), (ctx, input) =>
    core.getCommentThread(ctx, input.id),
  ),
  tool(
    'get_history',
    '查看一个节点的变更历史（谁在什么时候改了什么）；可只看某个字段。',
    core.historyInput,
    (ctx, input) => core.history(ctx, input),
  ),
];

export const toolMap = new Map(tools.map((t) => [t.name, t]));

const LABELS: Record<string, string> = {
  ...core.REQUIREMENT_STATUS_LABELS,
  ...core.TASK_STATUS_LABELS,
  ...core.IDEA_STATUS_LABELS,
};
const TYPE_LABELS: Record<string, string> = {
  ...core.NODE_TYPE_LABELS,
  ...core.REQUIREMENT_TYPE_LABELS,
  ...core.TASK_TYPE_LABELS,
};

/** 给 Agent 的输出附上中文名称：status 旁边加 statusLabel，type 旁边加 typeLabel。 */
export function withLabels(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withLabels);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = Object.create(null);
  for (const [key, v] of Object.entries(value)) {
    out[key] = withLabels(v);
    if (key === 'status' && typeof v === 'string' && LABELS[v]) out.statusLabel = LABELS[v];
    if (key === 'type' && typeof v === 'string' && TYPE_LABELS[v]) out.typeLabel = TYPE_LABELS[v];
  }
  return out;
}
