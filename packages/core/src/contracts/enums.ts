// 固定的枚举取值和中文名称。数据库里存英文代码，界面和 Agent 输出都附带中文名称。

export const NODE_TYPES = ['topic', 'idea', 'requirement', 'task'] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const NODE_TYPE_LABELS: Record<NodeType, string> = {
  topic: 'Topic',
  idea: '想法',
  requirement: '需求',
  task: '任务',
};

export const IDEA_STATUSES = ['open', 'discussing', 'concluded', 'converted', 'closed'] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

export const IDEA_STATUS_LABELS: Record<IdeaStatus, string> = {
  open: '待讨论',
  discussing: '讨论中',
  concluded: '已有结论',
  converted: '已转需求',
  closed: '已关闭',
};

export const REQUIREMENT_STATUSES = [
  'backlog',
  'planned',
  'in_progress',
  'reviewing',
  'ready',
  'rolling_out',
  'done',
  'paused',
  'cancelled',
] as const;
export type RequirementStatus = (typeof REQUIREMENT_STATUSES)[number];

export const REQUIREMENT_STATUS_LABELS: Record<RequirementStatus, string> = {
  backlog: '待排期',
  planned: '待开始',
  in_progress: '进行中',
  reviewing: '验收中',
  ready: '待上线',
  rolling_out: '灰度中',
  done: '已完成',
  paused: '已暂停',
  cancelled: '已取消',
};

export const REQUIREMENT_TYPES = ['product', 'tech', 'bug'] as const;
export type RequirementType = (typeof REQUIREMENT_TYPES)[number];

export const REQUIREMENT_TYPE_LABELS: Record<RequirementType, string> = {
  product: '产品需求',
  tech: '技术需求',
  bug: 'Bug',
};

export const TASK_STATUSES = [
  'todo',
  'in_progress',
  'to_review',
  'reviewing',
  'done',
  'cancelled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: '待开始',
  in_progress: '进行中',
  to_review: '待验收',
  reviewing: '验收中',
  done: '已完成',
  cancelled: '已取消',
};

export const TASK_TYPES = ['task', 'bug'] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  task: '任务',
  bug: 'Bug',
};

export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const PRIORITY_LABELS: Record<Priority, string> = {
  P0: 'P0 紧急',
  P1: 'P1 高',
  P2: 'P2 中',
  P3: 'P3 低',
};

export const VIAS = ['web', 'agent'] as const;
export type Via = (typeof VIAS)[number];

/** 已结束的状态：列表默认隐藏，"我在做的"也不再计入。 */
export const REQUIREMENT_CLOSED: readonly RequirementStatus[] = ['done', 'cancelled'];
export const TASK_CLOSED: readonly TaskStatus[] = ['done', 'cancelled'];
export const IDEA_CLOSED: readonly IdeaStatus[] = ['converted', 'closed'];

/** 需求进入这些状态后，如果还有未完成的任务就提示。 */
export const REQUIREMENT_SHIPPING: readonly RequirementStatus[] = ['ready', 'rolling_out', 'done'];

export const isRequirementClosed = (status: string) =>
  (REQUIREMENT_CLOSED as readonly string[]).includes(status);
export const isTaskClosed = (status: string) => (TASK_CLOSED as readonly string[]).includes(status);
export const isIdeaClosed = (status: string) => (IDEA_CLOSED as readonly string[]).includes(status);

export const FIELD_LABELS: Record<string, string> = {
  title: '标题',
  name: '名称',
  description: '描述',
  status: '状态',
  type: '类型',
  priority: '优先级',
  topic: 'Topic',
  requirement: '所属需求',
  owner: '负责人',
  assignee: '执行人',
  reviewer: '验收人',
  participants: '参与人',
  tags: '标签',
  blocked: '阻塞',
  chatId: '群',
  plannedStartDate: '计划开始',
  dueDate: '预计上线',
  taskDueDate: '计划完成',
  conclusion: '结论',
  archived: '归档',
};

export function statusLabel(type: NodeType, status: string): string {
  if (type === 'requirement') return REQUIREMENT_STATUS_LABELS[status as RequirementStatus] ?? '其他状态';
  if (type === 'task') return TASK_STATUS_LABELS[status as TaskStatus] ?? '其他状态';
  if (type === 'idea') return IDEA_STATUS_LABELS[status as IdeaStatus] ?? '其他状态';
  return status;
}
