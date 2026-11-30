-- CreateTable
CREATE TABLE "Member" (
    "nodeType" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "duty" TEXT NOT NULL,
    "role" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Member_pkey" PRIMARY KEY ("nodeType","nodeId","userId","duty")
);

-- CreateIndex
CREATE INDEX "Member_userId_nodeType_duty_idx" ON "Member"("userId", "nodeType", "duty");

-- CreateIndex
CREATE INDEX "Member_nodeType_nodeId_idx" ON "Member"("nodeType", "nodeId");


-- 保留旧字段以兼容现有应用；同一用户的不同职责分别迁移。
INSERT INTO "Member" ("nodeType", "nodeId", "userId", "duty")
SELECT 'requirement', "id", "ownerId", 'owner' FROM "Requirement" WHERE "ownerId" IS NOT NULL;
INSERT INTO "Member" ("nodeType", "nodeId", "userId", "duty")
SELECT 'requirement', "requirementId", "userId", 'member' FROM "RequirementParticipant";
INSERT INTO "Member" ("nodeType", "nodeId", "userId", "duty")
SELECT 'task', "id", "assigneeId", 'owner' FROM "Task" WHERE "assigneeId" IS NOT NULL;
INSERT INTO "Member" ("nodeType", "nodeId", "userId", "duty")
SELECT 'task', "id", "reviewerId", 'reviewer' FROM "Task" WHERE "reviewerId" IS NOT NULL;
