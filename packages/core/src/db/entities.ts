// Scalar identifiers deliberately keep the schema independent of a database driver.
export class User {
  id!: string;
  imId!: string;
  name!: string;
  avatar?: string;
  email?: string;
}
export class Node {
  id!: string;
  kind!: string;
  title!: string;
  description?: string;
  searchText?: string;
  status!: string;
  topicId?: string;
  requirementId?: string;
  type?: string;
  priority?: string;
  ownerId?: string;
  assigneeId?: string;
  reviewerId?: string;
  participantIds: string[] = [];
  blocked = false;
  blockedReason?: string;
  conclusion?: string;
  chatId?: string;
  planStart?: string;
  planEnd?: string;
  actualStart?: Date;
  actualEnd?: Date;
  previousStatus?: string;
  delayCount = 0;
  archived = false;
  createdAt!: Date;
  createdBy!: string;
  source!: string;
  updatedAt!: Date;
  updatedBy!: string;
  lastActivityAt!: Date;
}
export class Comment {
  id!: string;
  nodeId!: string;
  nodeKind!: string;
  parentId?: string;
  authorId!: string;
  source!: string;
  content!: string;
  links: string[] = [];
  mentions: string[] = [];
  decision = false;
  decisionAt?: Date;
  decisionBy: string[] = [];
  supersededBy?: string;
  resolved = false;
  retracted = false;
  system = false;
  payload?: object;
  createdAt!: Date;
  createdBy!: string;
  updatedAt!: Date;
  updatedBy!: string;
  lastActivityAt!: Date;
}
export class CommentVersion {
  id!: string;
  commentId!: string;
  content!: string;
  at!: Date;
  actorId!: string;
}
export class Tag {
  id!: string;
  name!: string;
  color?: string;
  description?: string;
  archived = false;
  mergedInto?: string;
  createdAt!: Date;
  createdBy!: string;
  source!: string;
  updatedAt!: Date;
  updatedBy!: string;
  lastActivityAt!: Date;
}
export class TagChange {
  id!: string;
  tagId!: string;
  action!: string;
  payload!: object;
  actorId!: string;
  source!: string;
  at!: Date;
}
export class NodeTag {
  id!: string;
  nodeId!: string;
  tagId!: string;
  active = true;
}
export class Link {
  id!: string;
  leftId!: string;
  rightId!: string;
  active = true;
}
export class IdeaSource {
  id!: string;
  ideaId!: string;
  requirementId!: string;
}
export class Outbox {
  id!: string;
  commentId!: string;
  createdAt!: Date;
  attempts = 0;
  deliveredAt?: Date;
}
export class AuthRecord {
  id!: string;
  kind!: string;
  userId?: string;
  tokenHash!: string;
  data?: object;
  expiresAt!: Date;
  revoked = false;
}
