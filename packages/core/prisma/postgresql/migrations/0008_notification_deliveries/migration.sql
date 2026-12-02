ALTER TABLE "Outbox" ADD COLUMN "audience" TEXT;

CREATE TABLE "NotificationDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "outboxId" TEXT NOT NULL REFERENCES "Outbox"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "kind" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "firstSendAt" TIMESTAMP(3),
    "sendingAppId" TEXT,
    "lastError" TEXT
);
CREATE UNIQUE INDEX "NotificationDelivery_outboxId_kind_recipient_key" ON "NotificationDelivery"("outboxId", "kind", "recipient");
CREATE INDEX "NotificationDelivery_status_nextAttemptAt_idx" ON "NotificationDelivery"("status", "nextAttemptAt");
CREATE INDEX "NotificationDelivery_outboxId_status_idx" ON "NotificationDelivery"("outboxId", "status");
