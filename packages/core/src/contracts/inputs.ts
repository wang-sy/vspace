// 每个写操作和查询的输入 schema。REST 校验、MCP 工具参数、CLI 都使用这里的定义。
import { z } from 'zod';
import {
  IDEA_STATUSES,
  NODE_TYPES,
  PRIORITIES,
  REQUIREMENT_STATUSES,
  REQUIREMENT_TYPES,
  TASK_STATUSES,
  TASK_TYPES,
} from './enums.ts';

const id = z.string().min(1);
const title = z.string().trim().min(1, '标题不能为空').max(200);
const markdown = z.string().max(100_000);
const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, '日期不存在');
const date = calendarDay.nullable();
const userRef = z.string().min(1).describe('用户 ID，或团队内唯一的用户名');
const tagNames = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .describe('标签名列表（整体替换）；不存在的标签会自动新建，建议先用 list_tags 复用已有标签');
const reason = z.string().trim().max(2000).optional().describe('变更原因，会写进系统评论');
const limit = z.number().int().min(1).max(200).optional();
const offset = z.number().int().min(0).optional();

export const nodeTypeSchema = z.enum(NODE_TYPES);
export const nodeRefInput = z.object({ type: nodeTypeSchema, id });
export type NodeRefInput = z.infer<typeof nodeRefInput>;

/** 列表过滤里的"无"：查没有 Topic 或没有需求的条目。 */
const noneOr = (schema: z.ZodString) => z.union([z.literal('none'), schema]);

export const MEMBER_ROLES = ['产品', '设计', '前端', '后端', '客户端', '算法', '数据', '测试', '运营', '项目管理'] as const;
export const memberInput = z.object({
  user: userRef,
  duty: z.enum(['owner', 'reviewer', 'member']).describe('owner：负责人/执行人；reviewer：验收人（仅任务）；member：关联人'),
  role: z.string().trim().max(20).nullable().optional().describe('职能角色，自由填写，最多 20 字'),
});
export type MemberInput = z.infer<typeof memberInput>;

// ---------- Topic ----------

export const createTopicInput = z.object({
  name: z.string().trim().min(1).max(80),
  description: markdown.optional(),
  ownerId: userRef.nullable().optional(),
  chatId: z.string().trim().max(100).nullable().optional(),
});

export const updateTopicInput = z.object({
  id,
  name: z.string().trim().min(1).max(80).optional(),
  description: markdown.optional(),
  ownerId: userRef.nullable().optional(),
  chatId: z.string().trim().max(100).nullable().optional(),
  archived: z.boolean().optional(),
});

export const mergeTopicsInput = z.object({ sourceIds: z.array(id).min(1).max(100), targetId: id });

// ---------- 想法 ----------

export const createIdeaInput = z.object({
  title,
  description: markdown.optional(),
  tags: tagNames.optional(),
});

export const updateIdeaInput = z.object({
  id,
  title: title.optional(),
  description: markdown.optional(),
  tags: tagNames.optional(),
  status: z.enum(IDEA_STATUSES).optional(),
  conclusion: markdown.optional().describe('结论；状态改为已有结论或已关闭时必填'),
});

export const convertIdeaInput = z.object({
  id,
  requirements: z
    .array(
      z.object({
        title,
        description: markdown.optional(),
        type: z.enum(REQUIREMENT_TYPES).optional(),
        priority: z.enum(PRIORITIES).optional(),
        topicId: z.string().nullable().optional().describe('Topic ID 或名称；不填则进入未归类'),
        ownerId: userRef.nullable().optional(),
      }),
    )
    .min(1)
    .max(20),
});

export const listIdeasInput = z.object({
  status: z.array(z.enum(IDEA_STATUSES)).optional().describe('默认只看待讨论、讨论中、已有结论'),
  tags: z.array(z.string()).optional().describe('标签名或 ID，需同时带有'),
  proposerId: userRef.optional(),
  includeClosed: z.boolean().optional(),
  limit,
  offset,
});

// ---------- 需求 ----------

const requirementFields = {
  members: z.array(memberInput).max(100).optional().describe('成员整体替换；不能与旧成员字段同时使用'),
  description: markdown.optional(),
  topicId: z.string().nullable().optional().describe('Topic ID 或名称；null 表示未归类'),
  type: z.enum(REQUIREMENT_TYPES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  ownerId: userRef.nullable().optional().describe('旧字段：替换全部负责人，null 清空；不能与 members 同时使用'),
  participantIds: z.array(userRef).max(50).optional().describe('旧字段：替换全部关联人；不能与 members 同时使用'),
  tags: tagNames.optional(),
  chatId: z.string().trim().max(100).nullable().optional(),
  plannedStartDate: date.optional(),
  dueDate: date.optional().describe('预计上线日期'),
};

export const createRequirementInput = z.object({
  title,
  ...requirementFields,
  status: z.enum(REQUIREMENT_STATUSES).optional().describe('默认待排期'),
  sourceIdeaIds: z.array(id).max(20).optional(),
});

export const updateRequirementInput = z.object({
  id,
  title: title.optional(),
  ...requirementFields,
  status: z.enum(REQUIREMENT_STATUSES).optional(),
  openTasks: z.enum(['done', 'cancel', 'keep']).optional().describe('完成需求时未完成任务的处理方式'),
  blocked: z.boolean().optional(),
  blockedReason: z.string().trim().max(2000).optional().describe('标记阻塞时必填'),
  reason: reason.describe('变更原因：暂停、取消时必填；改计划时间时建议填写'),
  cancelTaskIds: z
    .array(id)
    .optional()
    .describe('取消需求时一起取消的任务；不传则取消全部未完成任务'),
});

export const finishRequirementsInput = z.object({
  ids: z.array(id).min(1).max(200).describe('需求 ID 或唯一标题'),
  openTasks: z.enum(['done', 'cancel', 'keep']).default('keep'),
  reason,
});
export type FinishRequirementsInput = z.infer<typeof finishRequirementsInput>;

export const listRequirementsInput = z.object({
  topicId: noneOr(z.string()).optional().describe('Topic ID；传 none 查未归类的需求'),
  status: z.array(z.enum(REQUIREMENT_STATUSES)).optional(),
  type: z.array(z.enum(REQUIREMENT_TYPES)).optional(),
  priority: z.array(z.enum(PRIORITIES)).optional(),
  ownerId: userRef.optional(),
  participantId: userRef.optional(),
  memberId: userRef.optional(),
  role: z.string().trim().max(20).optional(),
  tags: z.array(z.string()).optional(),
  blocked: z.boolean().optional(),
  dueBefore: calendarDay.optional(),
  dueAfter: calendarDay.optional(),
  createdAfter: z.string().optional(),
  includeClosed: z.boolean().optional().describe('是否包含已完成、已取消'),
  query: z.string().optional(),
  limit,
  offset,
});

// ---------- 任务 ----------

const taskFields = {
  chatId: z.string().trim().max(100).nullable().optional(),
  members: z.array(memberInput).max(100).optional().describe('成员整体替换；不能与旧成员字段同时使用'),
  description: markdown.optional(),
  requirementId: id.nullable().optional().describe('所属需求；填写后 Topic 跟随需求'),
  topicId: z
    .string()
    .nullable()
    .optional()
    .describe('Topic ID 或名称；只在没有需求时生效，null 表示不挂'),
  type: z.enum(TASK_TYPES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  assigneeId: userRef.nullable().optional().describe('旧字段：替换全部执行人，null 清空；不能与 members 同时使用'),
  reviewerId: userRef.nullable().optional().describe('旧字段：替换全部验收人，null 清空；不能与 members 同时使用'),
  tags: tagNames.optional(),
  plannedStartDate: date.optional().describe('计划开始日期'),
  dueDate: date.optional().describe('计划完成日期'),
};

export const createTaskInput = z.object({
  title,
  ...taskFields,
  status: z.enum(TASK_STATUSES).optional().describe('默认待开始'),
});

export const updateTaskInput = z.object({
  id,
  title: title.optional(),
  ...taskFields,
  status: z.enum(TASK_STATUSES).optional(),
  blocked: z.boolean().optional(),
  blockedReason: z.string().trim().max(2000).optional(),
  reason,
});

export const listTasksInput = z.object({
  requirementId: noneOr(z.string()).optional().describe('需求 ID；传 none 查不属于任何需求的任务'),
  topicId: noneOr(z.string())
    .optional()
    .describe('Topic ID（包含其下需求的任务）；传 none 查没有 Topic 的任务'),
  directOnly: z.boolean().optional().describe('配合 topicId：只看直接挂在 Topic 下的任务'),
  assigneeId: userRef.optional(),
  reviewerId: userRef.optional(),
  memberId: userRef.optional(),
  role: z.string().trim().max(20).optional(),
  status: z.array(z.enum(TASK_STATUSES)).optional(),
  type: z.array(z.enum(TASK_TYPES)).optional(),
  priority: z.array(z.enum(PRIORITIES)).optional(),
  tags: z.array(z.string()).optional(),
  blocked: z.boolean().optional(),
  includeClosed: z.boolean().optional(),
  query: z.string().optional(),
  limit,
  offset,
});

// ---------- 关联 ----------

export const linkInput = z.object({ a: nodeRefInput, b: nodeRefInput });

// ---------- 标签 ----------

export const createTagInput = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().max(20).nullable().optional(),
  description: z.string().max(500).optional(),
});

export const updateTagInput = z.object({
  id,
  name: z.string().trim().min(1).max(40).optional(),
  color: z.string().max(20).nullable().optional(),
  description: z.string().max(500).optional(),
  archived: z.boolean().optional(),
});

export const mergeTagsInput = z.object({
  sourceId: id.describe('被合并的标签，合并后自动归档'),
  targetId: id.describe('保留的标签'),
});

export const listTagsInput = z.object({
  query: z.string().optional(),
  includeArchived: z.boolean().optional(),
});

export const listByTagsInput = z.object({
  tags: z.array(z.string()).min(1).describe('标签名或 ID，需同时带有'),
  includeClosed: z.boolean().optional(),
});

// ---------- 评论 ----------

export const addCommentInput = z.object({
  node: nodeRefInput,
  body: markdown.min(1, '内容不能为空'),
  links: z.array(z.string().url()).max(20).optional(),
  parentId: id.optional().describe('回复某条评论时填写；回复的回复仍挂在同一条顶层评论下'),
  mentionIds: z.array(userRef).max(50).optional().describe('@ 的用户；正文里的 @名字 也会识别'),
});

export const editCommentInput = z.object({
  id,
  body: markdown.min(1),
  links: z.array(z.string().url()).max(20).optional(),
});

export const listCommentsInput = z.object({
  node: nodeRefInput,
  markRead: z.boolean().optional().describe('更新当前用户的查看时间，影响网页的新回复提示'),
});

export const historyInput = z.object({
  node: nodeRefInput,
  field: z.string().optional().describe('只看某个字段，例如 status、dueDate'),
});

export const activityInput = z.object({
  includeReplies: z.boolean().optional(),
  topicId: z.string().optional(),
  from: calendarDay.optional(),
  to: calendarDay.optional(),
  limit,
  offset,
});

export const searchInput = z.object({
  query: z.string().trim().min(1),
  limit,
  offset,
});

export const listUsersInput = z.object({ query: z.string().optional() });

export const updateSettingsInput = z.object({
  timezone: z.string().min(1).max(64).optional(),
  notifyEnabled: z.boolean().optional(),
});

export type CreateTopicInput = z.infer<typeof createTopicInput>;
export type UpdateTopicInput = z.infer<typeof updateTopicInput>;
export type CreateIdeaInput = z.infer<typeof createIdeaInput>;
export type UpdateIdeaInput = z.infer<typeof updateIdeaInput>;
export type ConvertIdeaInput = z.infer<typeof convertIdeaInput>;
export type ListIdeasInput = z.infer<typeof listIdeasInput>;
export type CreateRequirementInput = z.infer<typeof createRequirementInput>;
export type UpdateRequirementInput = z.infer<typeof updateRequirementInput>;
export type ListRequirementsInput = z.infer<typeof listRequirementsInput>;
export type CreateTaskInput = z.infer<typeof createTaskInput>;
export type UpdateTaskInput = z.infer<typeof updateTaskInput>;
export type ListTasksInput = z.infer<typeof listTasksInput>;
export type LinkInput = z.infer<typeof linkInput>;
export type CreateTagInput = z.infer<typeof createTagInput>;
export type UpdateTagInput = z.infer<typeof updateTagInput>;
export type MergeTagsInput = z.infer<typeof mergeTagsInput>;
export type ListTagsInput = z.infer<typeof listTagsInput>;
export type ListByTagsInput = z.infer<typeof listByTagsInput>;
export type AddCommentInput = z.infer<typeof addCommentInput>;
export type EditCommentInput = z.infer<typeof editCommentInput>;
export type ListCommentsInput = z.infer<typeof listCommentsInput>;
export type HistoryInput = z.infer<typeof historyInput>;
export type ActivityInput = z.infer<typeof activityInput>;
export type SearchInput = z.infer<typeof searchInput>;
export type ListUsersInput = z.infer<typeof listUsersInput>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsInput>;

export const changeMemberInput = z.object({
  node: z.object({ type: z.enum(['requirement', 'task']), id }),
  user: userRef,
  duty: memberInput.shape.duty,
  action: z.enum(['add', 'remove', 'update']),
  newDuty: memberInput.shape.duty.optional(),
  role: memberInput.shape.role,
});

/** 跨 Topic 视图的共享筛选；日期使用 YYYY-MM-DD。 */
export const aggregateInput = z.object({
  includePersonSummary: z.boolean().optional(),
  topicIds: z.array(z.string()).optional().describe('Topic ID 或名称的列表，none 表示未归类'), memberId: z.string().optional().describe('用户 ID 或唯一用户名'), role: z.string().optional(),
  memberIds: z.array(userRef).max(100).optional().describe('多个成员取任一，不可与 memberId 同传'),
  roles: z.array(z.string().trim().min(1).max(20)).max(100).optional().describe('多个职能取任一，不可与 role 同传；成员与职能匹配同一条记录'),
  status: z.array(z.union([z.enum(REQUIREMENT_STATUSES), z.enum(TASK_STATUSES)])).optional(),
  priority: z.array(z.enum(PRIORITIES)).optional(),
  type: z.array(z.union([z.enum(REQUIREMENT_TYPES), z.enum(TASK_TYPES)])).optional(),
  includeClosed: z.boolean().optional().describe('甘特默认隐藏已完成、已取消，按关闭状态筛选时默认显示；其他视图默认包含已关闭'),
  mine: z.boolean().optional(), overdue: z.boolean().optional(), blocked: z.boolean().optional(),
  unfinished: z.boolean().optional(), query: z.string().optional(), includeTasks: z.boolean().optional(), includeActivityDates: z.boolean().optional(),
  dateMode: z.enum(['lifecycle', 'gantt']).optional().describe('lifecycle 按事项存续区间，gantt 按网页甘特的计划或有证据的活动日期筛选；单纯记录的执行日期不算窗口活动'),
  from: calendarDay.optional(), to: calendarDay.optional(),
});
export type AggregateInput = z.infer<typeof aggregateInput>;
