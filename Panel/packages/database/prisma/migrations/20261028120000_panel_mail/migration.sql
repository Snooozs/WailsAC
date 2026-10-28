-- CreateEnum
CREATE TYPE "MailDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "MailStatus" AS ENUM ('RECEIVED', 'QUEUED', 'SENDING', 'SENT', 'FAILED', 'BOUNCED');

-- CreateEnum
CREATE TYPE "MailKind" AS ENUM ('RECEIVED', 'REPORT', 'BOUNCE', 'MANUAL', 'SYSTEM');

-- CreateTable
CREATE TABLE "mail_messages" (
    "id" TEXT NOT NULL,
    "direction" "MailDirection" NOT NULL,
    "status" "MailStatus" NOT NULL,
    "kind" "MailKind" NOT NULL,
    "mailbox" VARCHAR(255) NOT NULL,
    "folder" VARCHAR(255),
    "imapUidValidity" BIGINT,
    "imapUid" INTEGER,
    "messageId" VARCHAR(998),
    "inReplyTo" VARCHAR(998),
    "references" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "threadId" TEXT NOT NULL,
    "category" VARCHAR(64),
    "fromAddress" VARCHAR(320) NOT NULL,
    "fromName" VARCHAR(255),
    "toAddresses" TEXT[],
    "ccAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "replyTo" VARCHAR(320),
    "subject" VARCHAR(998) NOT NULL,
    "textBody" TEXT,
    "htmlBody" TEXT,
    "snippet" VARCHAR(300) NOT NULL,
    "headers" JSONB,
    "isSpam" BOOLEAN NOT NULL DEFAULT false,
    "spamScore" DOUBLE PRECISION,
    "authSummary" VARCHAR(255),
    "userId" TEXT,
    "licenseId" TEXT,
    "sentById" TEXT,
    "sentByName" TEXT,
    "dedupeKey" VARCHAR(200),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" VARCHAR(1000),
    "sentAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_attachments" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "filename" VARCHAR(255) NOT NULL,
    "contentType" VARCHAR(255) NOT NULL,
    "size" INTEGER NOT NULL,
    "contentId" VARCHAR(255),
    "inline" BOOLEAN NOT NULL DEFAULT false,
    "content" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mailbox_sync_states" (
    "id" TEXT NOT NULL,
    "mailbox" VARCHAR(255) NOT NULL,
    "folder" VARCHAR(255) NOT NULL,
    "uidValidity" BIGINT,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" VARCHAR(1000),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mailbox_sync_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_preferences" (
    "userId" TEXT NOT NULL,
    "licenseReminders" BOOLEAN NOT NULL DEFAULT true,
    "serverAlerts" BOOLEAN NOT NULL DEFAULT true,
    "weeklyDigest" BOOLEAN NOT NULL DEFAULT false,
    "locale" VARCHAR(5) NOT NULL DEFAULT 'en',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_preferences_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "mail_suppressions" (
    "address" VARCHAR(320) NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_suppressions_pkey" PRIMARY KEY ("address")
);

-- CreateIndex
CREATE UNIQUE INDEX "mail_messages_dedupeKey_key" ON "mail_messages"("dedupeKey");

-- CreateIndex
CREATE INDEX "mail_messages_direction_createdAt_idx" ON "mail_messages"("direction", "createdAt");

-- CreateIndex
CREATE INDEX "mail_messages_status_nextAttemptAt_idx" ON "mail_messages"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "mail_messages_threadId_idx" ON "mail_messages"("threadId");

-- CreateIndex
CREATE INDEX "mail_messages_messageId_idx" ON "mail_messages"("messageId");

-- CreateIndex
CREATE INDEX "mail_messages_userId_idx" ON "mail_messages"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "mail_messages_mailbox_folder_imapUidValidity_imapUid_key" ON "mail_messages"("mailbox", "folder", "imapUidValidity", "imapUid");

-- CreateIndex
CREATE INDEX "mail_attachments_messageId_idx" ON "mail_attachments"("messageId");

-- AddForeignKey
ALTER TABLE "mail_attachments" ADD CONSTRAINT "mail_attachments_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "mail_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_preferences" ADD CONSTRAINT "email_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

