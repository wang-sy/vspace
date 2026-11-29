ALTER TABLE "Outbox" ADD COLUMN "nextAttemptAt" DATETIME;
ALTER TABLE "Outbox" ADD COLUMN "leaseUntil" DATETIME;
ALTER TABLE "Outbox" ADD COLUMN "plannedAt" DATETIME;
CREATE TABLE "NotificationDelivery" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "outboxId" TEXT NOT NULL,
 "kind" TEXT NOT NULL,
 "recipient" TEXT NOT NULL,
 "deliveredAt" DATETIME
);
CREATE UNIQUE INDEX "NotificationDelivery_outboxId_kind_recipient_key" ON "NotificationDelivery"("outboxId", "kind", "recipient");
CREATE INDEX "Outbox_deliveredAt_nextAttemptAt_idx" ON "Outbox"("deliveredAt", "nextAttemptAt");
