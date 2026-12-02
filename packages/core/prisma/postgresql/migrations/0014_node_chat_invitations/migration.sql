CREATE TABLE "NodeChatInvitation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "appId" TEXT NOT NULL,
    "tenantKey" TEXT NOT NULL,
    "nodeType" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT
);
CREATE UNIQUE INDEX "NodeChatInvitation_target" ON "NodeChatInvitation"("appId","tenantKey","nodeType","nodeId","chatId","userId");
CREATE INDEX "NodeChatInvitation_due" ON "NodeChatInvitation"("appId","tenantKey","nextAttemptAt");
CREATE INDEX "NodeChatInvitation_nodeType_nodeId_idx" ON "NodeChatInvitation"("nodeType","nodeId");
