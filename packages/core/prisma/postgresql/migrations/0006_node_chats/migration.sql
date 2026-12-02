ALTER TABLE "Task" ADD COLUMN "chatId" TEXT;

CREATE TABLE "NodeChatCreation" (
    "appId" TEXT NOT NULL,
    "nodeType" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chatId" TEXT,
    PRIMARY KEY ("nodeType", "nodeId")
);
CREATE UNIQUE INDEX "NodeChatCreation_requestId_key" ON "NodeChatCreation"("requestId");
