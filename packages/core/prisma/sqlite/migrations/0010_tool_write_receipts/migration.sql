CREATE TABLE "ToolWriteReceipt" (
    "userId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "resourceId" TEXT,
    CONSTRAINT "ToolWriteReceipt_pkey" PRIMARY KEY ("userId", "tool", "key"),
    CONSTRAINT "ToolWriteReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
