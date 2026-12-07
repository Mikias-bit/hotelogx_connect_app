-- Remove demo defaults for future subscriptions; preserve existing records.
ALTER TABLE "Subscription"
  ALTER COLUMN "status" SET DEFAULT 'Not configured',
  ALTER COLUMN "rooms" SET DEFAULT 0,
  ALTER COLUMN "seatsUsed" SET DEFAULT 0,
  ALTER COLUMN "startedOn" SET DEFAULT '',
  ALTER COLUMN "renewsOn" SET DEFAULT '',
  ALTER COLUMN "paymentBrand" DROP DEFAULT,
  ALTER COLUMN "paymentLast4" DROP DEFAULT,
  ALTER COLUMN "paymentExpiry" DROP DEFAULT,
  ALTER COLUMN "paymentHolder" DROP DEFAULT;
