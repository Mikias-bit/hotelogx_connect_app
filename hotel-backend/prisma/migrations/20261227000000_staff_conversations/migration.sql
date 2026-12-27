ALTER TABLE "WaThread" ADD COLUMN "lastInboundAt" TIMESTAMP(3);
ALTER TABLE "WaMessage" ADD COLUMN "providerMessageId" TEXT,
  ADD COLUMN "deliveryStatus" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "deliveryError" TEXT,
  ADD COLUMN "authorId" TEXT;
CREATE INDEX "WaMessage_hotelId_providerMessageId_idx" ON "WaMessage"("hotelId", "providerMessageId");
