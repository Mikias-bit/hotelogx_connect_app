ALTER TABLE "KnowledgeDoc" ADD COLUMN "audience" TEXT NOT NULL DEFAULT 'guest', ADD COLUMN "validFrom" TIMESTAMP(3), ADD COLUMN "validUntil" TIMESTAMP(3);
ALTER TABLE "Message" ADD COLUMN "knowledgeReferences" JSONB;
ALTER TABLE "Message" ADD COLUMN "intentContext" JSONB;
UPDATE "KnowledgeDoc" SET "audience" = 'staff' WHERE "category" IN ('Standard operating procedures', 'Complaint and escalation rules', 'Lost and found procedures');
CREATE TABLE "KnowledgeEntry" (
 "id" TEXT PRIMARY KEY, "hotelId" TEXT NOT NULL, "kind" TEXT NOT NULL, "category" TEXT NOT NULL,
 "title" TEXT NOT NULL, "content" TEXT NOT NULL, "aliases" JSONB NOT NULL, "config" JSONB NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'draft', "audience" TEXT NOT NULL DEFAULT 'guest',
 "validFrom" TIMESTAMP(3), "validUntil" TIMESTAMP(3), "approvedBy" TEXT, "approvedAt" TIMESTAMP(3),
 "version" INTEGER NOT NULL DEFAULT 1, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "KnowledgeEntry_hotelId_status_kind_idx" ON "KnowledgeEntry"("hotelId", "status", "kind");
CREATE TABLE "KnowledgeGap" (
 "id" TEXT PRIMARY KEY, "hotelId" TEXT NOT NULL, "fingerprint" TEXT NOT NULL, "question" TEXT NOT NULL,
 "category" TEXT NOT NULL, "occurrences" INTEGER NOT NULL DEFAULT 1, "status" TEXT NOT NULL DEFAULT 'open',
 "lastConversationId" TEXT, "answerEntryId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "KnowledgeGap_hotelId_fingerprint_key" ON "KnowledgeGap"("hotelId", "fingerprint");
CREATE INDEX "KnowledgeGap_hotelId_status_idx" ON "KnowledgeGap"("hotelId", "status");

UPDATE "KnowledgeDoc" SET "aiReady" = false, "status" = 'needs_review' WHERE "category" IN ('Temporary announcements', 'Service disruptions', 'Seasonal information') AND "validUntil" IS NULL;
