ALTER TABLE "DailyReportSource"
  ADD COLUMN "automatic" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "provisioningStatus" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "provisionedFingerprint" TEXT;
