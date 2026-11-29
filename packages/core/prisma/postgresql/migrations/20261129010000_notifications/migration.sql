ALTER TABLE "Outbox" ADD COLUMN "nextAttemptAt" TIMESTAMP(3);
ALTER TABLE "Outbox" ADD COLUMN "leaseUntil" TIMESTAMP(3);
ALTER TABLE "Outbox" ADD COLUMN "plannedAt" TIMESTAMP(3);
CREATE TABLE "NotificationDelivery" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "outboxId" TEXT NOT NULL,
 "kind" TEXT NOT NULL,
 "recipient" TEXT NOT NULL,
 "deliveredAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "NotificationDelivery_outboxId_kind_recipient_key" ON "NotificationDelivery"("outboxId", "kind", "recipient");
CREATE INDEX "Outbox_deliveredAt_nextAttemptAt_idx" ON "Outbox"("deliveredAt", "nextAttemptAt");
