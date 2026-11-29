-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "imId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatar" TEXT,
    "email" TEXT
);

-- CreateTable
CREATE TABLE "Node" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "searchText" TEXT,
    "status" TEXT NOT NULL,
    "topicId" TEXT,
    "requirementId" TEXT,
    "type" TEXT,
    "priority" TEXT,
    "ownerId" TEXT,
    "assigneeId" TEXT,
    "reviewerId" TEXT,
    "participantIds" JSONB NOT NULL,
    "blocked" BOOLEAN NOT NULL,
    "blockedReason" TEXT,
    "conclusion" TEXT,
    "chatId" TEXT,
    "planStart" TEXT,
    "planEnd" TEXT,
    "actualStart" DATETIME,
    "actualEnd" DATETIME,
    "previousStatus" TEXT,
    "delayCount" INTEGER NOT NULL,
    "archived" BOOLEAN NOT NULL,
    "createdAt" DATETIME NOT NULL,
    "createdBy" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "lastActivityAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Comment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "nodeId" TEXT NOT NULL,
    "nodeKind" TEXT NOT NULL,
    "parentId" TEXT,
    "authorId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "links" JSONB NOT NULL,
    "mentions" JSONB NOT NULL,
    "decision" BOOLEAN NOT NULL,
    "decisionAt" DATETIME,
    "decisionBy" JSONB NOT NULL,
    "supersededBy" TEXT,
    "resolved" BOOLEAN NOT NULL,
    "retracted" BOOLEAN NOT NULL,
    "system" BOOLEAN NOT NULL,
    "payload" JSONB,
    "createdAt" DATETIME NOT NULL,
    "createdBy" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "lastActivityAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CommentVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "commentId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "at" DATETIME NOT NULL,
    "actorId" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "Tag" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "description" TEXT,
    "archived" BOOLEAN NOT NULL,
    "mergedInto" TEXT,
    "createdAt" DATETIME NOT NULL,
    "createdBy" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "lastActivityAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "TagChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tagId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "actorId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "NodeTag" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "nodeId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL
);

-- CreateTable
CREATE TABLE "Link" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "leftId" TEXT NOT NULL,
    "rightId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL
);

-- CreateTable
CREATE TABLE "IdeaSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ideaId" TEXT NOT NULL,
    "requirementId" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "Outbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "commentId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL,
    "attempts" INTEGER NOT NULL,
    "deliveredAt" DATETIME
);

-- CreateTable
CREATE TABLE "AuthRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "userId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "data" JSONB,
    "expiresAt" DATETIME NOT NULL,
    "revoked" BOOLEAN NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "User_imId_key" ON "User"("imId");

-- CreateIndex
CREATE UNIQUE INDEX "Tag_name_key" ON "Tag"("name");

-- CreateIndex
CREATE UNIQUE INDEX "NodeTag_nodeId_tagId_key" ON "NodeTag"("nodeId", "tagId");

-- CreateIndex
CREATE UNIQUE INDEX "Link_leftId_rightId_key" ON "Link"("leftId", "rightId");

