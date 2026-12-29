CREATE TABLE "ReportingRules" (
  "hotelId" TEXT NOT NULL PRIMARY KEY,
  "engineHotelId" TEXT NOT NULL,
  "rules" JSONB NOT NULL,
  "publishedRules" JSONB NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "publishedVersion" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "updatedBy" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "publishedAt" TIMESTAMP(3)
);
CREATE INDEX "ReportingRules_status_idx" ON "ReportingRules"("status");
CREATE TABLE "ReportingRulesHistory" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "hotelId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "rules" JSONB NOT NULL,
  "actorId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ReportingRulesHistory_hotelId_version_key" ON "ReportingRulesHistory"("hotelId", "version");
