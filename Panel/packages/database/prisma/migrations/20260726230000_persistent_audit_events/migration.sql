CREATE TABLE "audit_events" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT,
    "licenseId" TEXT,
    "targetType" TEXT,
    "targetId" TEXT,
    "statusCode" INTEGER,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "audit_events_licenseId_createdAt_idx" ON "audit_events"("licenseId", "createdAt");
CREATE INDEX "audit_events_actorId_createdAt_idx" ON "audit_events"("actorId", "createdAt");
CREATE INDEX "audit_events_source_action_createdAt_idx" ON "audit_events"("source", "action", "createdAt");
CREATE INDEX "audit_events_createdAt_idx" ON "audit_events"("createdAt");
