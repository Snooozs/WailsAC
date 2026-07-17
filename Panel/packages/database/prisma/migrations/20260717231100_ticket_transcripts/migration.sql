-- CreateTable
CREATE TABLE "ticket_transcripts" (
    "id" TEXT NOT NULL,
    "originalTicketId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "status" "TicketStatus" NOT NULL,
    "messages" JSONB NOT NULL,
    "deletedByName" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ticketCreatedAt" TIMESTAMP(3) NOT NULL,
    "ticketUpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ticket_transcripts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ticket_transcripts_deletedAt_idx" ON "ticket_transcripts"("deletedAt");
