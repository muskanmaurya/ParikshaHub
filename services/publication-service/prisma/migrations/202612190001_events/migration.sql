CREATE TABLE "OutboxEvent" (
  "eventId" UUID PRIMARY KEY,
  "envelope" JSONB NOT NULL,
  "routingKey" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedAt" TIMESTAMPTZ(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttempt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "claim" UUID,
  "leaseUntil" TIMESTAMPTZ(3)
);
CREATE INDEX "OutboxEvent_publishedAt_nextAttempt_createdAt_idx"
  ON "OutboxEvent" ("publishedAt", "nextAttempt", "createdAt");

CREATE TABLE "ProcessedEvent" (
  "consumer" TEXT NOT NULL,
  "eventId" UUID NOT NULL,
  "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("consumer", "eventId")
);
