-- Leave policy (Group C). Additive only; every default keeps today's behaviour.
ALTER TYPE "AttendanceRequestType" ADD VALUE IF NOT EXISTS 'COMP_OFF';
ALTER TYPE "EntityType" ADD VALUE IF NOT EXISTS 'LEAVE_REQUEST';

ALTER TABLE "leave_types"
  ADD COLUMN "min_notice_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "max_consecutive_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "allow_backdated" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "backdated_max_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "document_required_after_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sandwich_rule" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "accrual" TEXT NOT NULL DEFAULT 'ANNUAL',
  ADD COLUMN "prorate_first_year" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "allowed_during_probation" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "approval_flow" TEXT NOT NULL DEFAULT 'MANAGER',
  ADD COLUMN "is_comp_off" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "comp_off_expiry_days" INTEGER NOT NULL DEFAULT 90,
  ADD COLUMN "encashable" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "leave_requests"
  ADD COLUMN "approval_level" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "cancel_request_status" TEXT,
  ADD COLUMN "cancel_requested_at" TIMESTAMP(3),
  ADD COLUMN "cancel_request_reason" TEXT,
  ADD COLUMN "cancel_decision_note" TEXT;

ALTER TABLE "leave_balance_adjustments"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "expires_on" DATE,
  ADD COLUMN "source_id" TEXT;

CREATE TABLE "leave_approvals" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "leave_request_id" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "approver_id" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "leave_approvals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "leave_approvals_leave_request_id_idx" ON "leave_approvals"("leave_request_id");
ALTER TABLE "leave_approvals" ADD CONSTRAINT "leave_approvals_leave_request_id_fkey" FOREIGN KEY ("leave_request_id") REFERENCES "leave_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "leave_quota_history" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "leave_type_id" TEXT NOT NULL,
    "from_year" INTEGER NOT NULL,
    "annual_quota" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "leave_quota_history_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "leave_quota_history_leave_type_id_from_year_key" ON "leave_quota_history"("leave_type_id", "from_year");
ALTER TABLE "leave_quota_history" ADD CONSTRAINT "leave_quota_history_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "leave_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;
