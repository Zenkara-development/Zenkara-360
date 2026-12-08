-- Attendance requests: missed punch, work from home, on duty.
-- Additive only: new enums and a new table; no existing table changes.
CREATE TYPE "AttendanceRequestType" AS ENUM ('MISSED_PUNCH', 'WFH', 'ON_DUTY');
CREATE TYPE "AttendanceRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE "attendance_requests" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" "AttendanceRequestType" NOT NULL,
    "date" DATE NOT NULL,
    "check_in_at" TIMESTAMP(3),
    "check_out_at" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "status" "AttendanceRequestStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "record_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "attendance_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "attendance_requests_org_id_status_idx" ON "attendance_requests"("org_id", "status");
CREATE INDEX "attendance_requests_user_id_date_idx" ON "attendance_requests"("user_id", "date");

ALTER TABLE "attendance_requests" ADD CONSTRAINT "attendance_requests_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_requests" ADD CONSTRAINT "attendance_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_requests" ADD CONSTRAINT "attendance_requests_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
