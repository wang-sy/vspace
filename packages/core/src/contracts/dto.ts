// 对外返回的数据形状。REST、MCP、CLI 和网页共用这些类型。
// 所有时间都是 ISO 8601 UTC 字符串；计划类日期是 YYYY-MM-DD。

import type {
  IdeaStatus,
  NodeType,
  Priority,
  RequirementStatus,
  RequirementType,
  TaskStatus,
  TaskType,
  Via,
} from './enums.ts';

export interface UserRef {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface MemberRef {
  user: UserRef;
  duty: 'owner' | 'reviewer' | 'member';
  role: string | null;
}

export interface Me extends UserRef {
  email: string | null;
  timezone: string;
  notifyEnabled: boolean;
}

export interface TagRef {
  id: string;
  name: string;
  color: string | null;
}

export interface Tag extends TagRef {
  description: string;
  archived: boolean;
  mergedInto: TagRef | null;
  usage: number;
  createdBy: UserRef | null;
  createdAt: string;
}

/** 指向任意节点的引用，附带标题和状态，方便直接展示。 */
export interface NodeRef {
  type: NodeType;
  id: string;
  title: string;
  status: string | null;
}

export interface TopicRef {
  id: string;
  name: string;
}

export interface Topic extends TopicRef {
  description: string;
  owner: UserRef | null;
  chatId: string | null;
  archived: boolean;
  mergedInto: TopicRef | null;
  counts: {
    activeRequirements: number;
    blocked: number;
    openTasks: number;
  };
  createdAt: string;
  lastActivityAt: string;
}

export interface Blocked {
  blocked: boolean;
  blockedReason: string | null;
  blockedAt: string | null;
}

export interface RequirementSummary extends Blocked {
  businessActivityAt?: string | null;
  manualActivityAt?: string | null;
  lastEvidencedAt?: string | null;
  firstEvidencedAt?: string | null;
  activityDates?: string[];
  lastEvidenceKind?: string | null;
  id: string;
  title: string;
  type: RequirementType;
  priority: Priority;
  status: RequirementStatus;
  topic: TopicRef | null;
  owner: UserRef | null;
  owners: UserRef[];
  members: MemberRef[];
  tags: TagRef[];
  plannedStartDate: string | null;
  dueDate: string | null;
  actualStartAt: string | null;
  actualDoneAt: string | null;
  closedAt: string | null;
  delayCount: number;
  taskCounts: { total: number; done: number; open: number };
  createdAt: string;
  lastActivityAt: string;
}

export interface StatusPeriod {
  status: string;
  enteredAt: string;
  by: UserRef | null;
  /** 停留时长（秒）；当前状态为 null。 */
  durationSeconds: number | null;
}

export interface Audit {
  createdBy: UserRef | null;
  createdVia: Via;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}

export interface RequirementDetail extends RequirementSummary, Audit {
  evidenceSources?: { type: string; at: string | null; restricted: boolean }[];
  evidencedHistory?: { status: string; at: string | null; actorKind: string }[];
  description: string;
  participants: UserRef[];
  chatId: string | null;
  pausedFrom: RequirementStatus | null;
  actualStartAt: string | null;
  actualDoneAt: string | null;
  sourceIdeas: NodeRef[];
  links: NodeRef[];
  tasks: TaskSummary[];
  /** 需求已进入待上线及之后、但仍有未完成任务时的数量；否则为 0。 */
  openTasksAfterShipping: number;
  statusHistory: StatusPeriod[];
}

export interface TaskSummary extends Blocked {
  businessActivityAt?: string | null;
  manualActivityAt?: string | null;
  lastEvidencedAt?: string | null;
  firstEvidencedAt?: string | null;
  activityDates?: string[];
  lastEvidenceKind?: string | null;
  id: string;
  title: string;
  type: TaskType;
  priority: Priority;
  status: TaskStatus;
  requirement: NodeRef | null;
  /** 实际归属的 Topic：有需求时跟随需求。 */
  topic: TopicRef | null;
  assignee: UserRef | null;
  reviewer: UserRef | null;
  assignees: UserRef[];
  reviewers: UserRef[];
  members: MemberRef[];
  tags: TagRef[];
  plannedStartDate: string | null;
  dueDate: string | null;
  createdAt: string;
  lastActivityAt: string;
  closedAt: string | null;
}

export interface TaskDetail extends TaskSummary, Audit {
  chatId: string | null;
  description: string;
  actualStartAt: string | null;
  actualDoneAt: string | null;
  links: NodeRef[];
  statusHistory: StatusPeriod[];
}

export interface IdeaSummary {
  id: string;
  title: string;
  status: IdeaStatus;
  proposer: UserRef | null;
  tags: TagRef[];
  commentCount: number;
  createdAt: string;
  lastActivityAt: string;
}

export interface IdeaDetail extends IdeaSummary, Audit {
  description: string;
  conclusion: string;
  requirements: NodeRef[];
  links: NodeRef[];
}

export type LinkKind = 'doc' | 'design' | 'mr' | 'chat' | 'link';

export interface LinkCard {
  url: string;
  kind: LinkKind;
  label: string;
}

export type FieldValue = string | number | boolean | null | { id: string; name: string } | { id: string; name: string }[];

export interface FieldChange {
  field: string;
  from: FieldValue;
  to: FieldValue;
}

/** 系统评论携带的结构化事件。它同时是给人看的时间线和给系统查询的变更记录。 */
export type SystemEvent =
  | { kind: 'created'; from?: NodeRef }
  | {
      kind: 'changed';
      changes: FieldChange[];
      reason?: string;
      /** 自动推进：由哪个任务的变化触发。 */
      triggeredBy?: NodeRef;
    }
  | { kind: 'linked' | 'unlinked'; target: NodeRef }
  | { kind: 'converted'; requirements: NodeRef[] };

export interface Comment {
  id: string;
  node: NodeRef;
  parentId: string | null;
  kind: 'user' | 'system';
  /** 此记录来自受限的历史导入，其身份、正文和链接已脱敏。 */
  restrictedSource: boolean;
  author: UserRef | null;
  /** 系统评论的操作人；自动推进时为 null，表示"系统"。 */
  actor: UserRef | null;
  via: Via;
  clientName: string | null;
  body: string;
  links: LinkCard[];
  event: SystemEvent | null;
  resolved: boolean;
  retracted: boolean;
  edited: boolean;
  createdAt: string;
  replies: Comment[];
  /** 自我上次打开该节点以来有新回复。 */
  hasNewReplies: boolean;
}

export interface CommentVersion {
  body: string;
  links: string[];
  createdAt: string;
}

export interface PersonWork {
  user: UserRef;
  requirements: RequirementSummary[];
  tasks: TaskSummary[];
  blockedCount: number;
}

export interface OverviewProgress {
  requirements: RequirementSummary[];
  total: number;
  done: number;
  statusCounts: Record<string, number>;
  completedRecently: RequirementSummary[];
  startedRecently: RequirementSummary[];
  overdue: RequirementSummary[];
}

export interface TopicOverview extends OverviewProgress {
  followUpTasks: TaskSummary[];
  topics: (Pick<OverviewProgress, 'total' | 'done' | 'statusCounts'> & { topic: TopicRef | null })[];
  people?: PersonWork[];
  blocked: (RequirementSummary | TaskSummary)[];
  upcoming: RequirementSummary[];
  recentProgress: Comment[];
}

export interface MyItems {
  toReview: TaskSummary[];
  doingTasks: TaskSummary[];
  ownedRequirements: RequirementSummary[];
  blocked: { requirements: RequirementSummary[]; tasks: TaskSummary[] };
  mentions: Comment[];
  ideas: IdeaSummary[];
}

export interface SearchResult {
  topics: Topic[];
  ideas: IdeaSummary[];
  requirements: RequirementSummary[];
  tasks: TaskSummary[];
}

export interface TaggedItems {
  tags: Tag[];
  ideas: IdeaSummary[];
  requirements: RequirementSummary[];
  tasks: TaskSummary[];
}

export interface TagEventView {
  kind: 'created' | 'renamed' | 'updated' | 'merged' | 'archived' | 'restored';
  data: Record<string, string | null>;
  actor: UserRef | null;
  createdAt: string;
}

export interface HistoryEntry {
  at: string;
  actor: UserRef | null;
  via: Via;
  event: SystemEvent;
  commentId: string;
}

export interface ApiTokenView {
  id: string;
  kind: 'cli' | 'mcp';
  clientName: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface Page<T> {
  items: T[];
}
