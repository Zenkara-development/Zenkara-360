-- CreateEnum
CREATE TYPE "WorkReportType" AS ENUM ('DAILY', 'WEEKLY');

-- CreateEnum
CREATE TYPE "WorkReportStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'CHANGES_REQUESTED');

-- CreateTable
CREATE TABLE "work_reports" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "type" "WorkReportType" NOT NULL DEFAULT 'DAILY',
    "period_start" DATE NOT NULL,
    "summary" TEXT NOT NULL,
    "plans" TEXT,
    "blockers" TEXT,
    "hours_worked" DOUBLE PRECISION,
    "status" "WorkReportStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted_at" TIMESTAMP(3),
    "reviewer_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reviewed_by_user_id" TEXT,
    "review_comment" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "work_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "work_reports_org_id_period_start_idx" ON "work_reports"("org_id", "period_start");

-- CreateIndex
CREATE INDEX "work_reports_reviewer_id_status_idx" ON "work_reports"("reviewer_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "work_reports_employee_id_type_period_start_key" ON "work_reports"("employee_id", "type", "period_start");

-- AddForeignKey
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

