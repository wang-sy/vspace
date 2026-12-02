CREATE TABLE "FeishuJoinTicket" (
    "tokenHash" TEXT NOT NULL PRIMARY KEY,
    "appId" TEXT NOT NULL,
    "tenantKey" TEXT NOT NULL,
    "openId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatarUrl" TEXT,
    "email" TEXT,
    "enterpriseEmail" TEXT,
    "unionId" TEXT,
    "next" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL
);
CREATE INDEX "FeishuJoinTicket_expiresAt_idx" ON "FeishuJoinTicket"("expiresAt");
