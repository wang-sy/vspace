CREATE TABLE "FeishuIdentity" (
    "appId" TEXT NOT NULL,
    "openId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tenantKey" TEXT NOT NULL,
    CONSTRAINT "FeishuIdentity_pkey" PRIMARY KEY ("appId", "openId"),
    CONSTRAINT "FeishuIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "FeishuIdentity_appId_userId_key" ON "FeishuIdentity"("appId", "userId");
