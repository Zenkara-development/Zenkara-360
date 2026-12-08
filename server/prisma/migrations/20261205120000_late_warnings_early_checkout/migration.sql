-- Late-arrival warnings (per policy group). Off by default: existing groups keep
-- the monthly "lates allowed / every N extra / converts to" rule unchanged.
ALTER TABLE "attendance_policy_groups" ADD COLUMN IF NOT EXISTS "late_warning_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "attendance_policy_groups" ADD COLUMN IF NOT EXISTS "late_warning_limit" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "attendance_policy_groups" ADD COLUMN IF NOT EXISTS "late_warning_action" TEXT NOT NULL DEFAULT 'HALF_DAY';

-- Early check-out needs a reason (per policy group). Off by default.
ALTER TABLE "attendance_policy_groups" ADD COLUMN IF NOT EXISTS "early_checkout_reason_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "attendance_policy_groups" ADD COLUMN IF NOT EXISTS "early_checkout_reason_minutes" INTEGER NOT NULL DEFAULT 10;

-- The reason given, and how early, on the session that was closed early.
ALTER TABLE "attendance_records" ADD COLUMN IF NOT EXISTS "early_checkout_reason" TEXT;
ALTER TABLE "attendance_records" ADD COLUMN IF NOT EXISTS "early_checkout_minutes" INTEGER;
