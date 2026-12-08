-- Forgive late arrival when full-day hours are worked (per shift group). Off by default.
ALTER TABLE "attendance_policy_groups" ADD COLUMN IF NOT EXISTS "late_waived_if_hours_met" BOOLEAN NOT NULL DEFAULT false;
