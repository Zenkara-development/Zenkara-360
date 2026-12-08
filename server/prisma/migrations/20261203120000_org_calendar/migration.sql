-- CreateEnum
CREATE TYPE "OrgEventCategory" AS ENUM ('COMPANY', 'MEETING', 'TRAINING', 'CELEBRATION', 'DEADLINE', 'OTHER');

-- CreateTable
CREATE TABLE "org_events" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "category" "OrgEventCategory" NOT NULL DEFAULT 'COMPANY',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "all_day" BOOLEAN NOT NULL DEFAULT true,
    "start_time" TEXT,
    "end_time" TEXT,
    "venue" TEXT,
    "department_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "location_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "org_events_org_id_start_date_idx" ON "org_events"("org_id", "start_date");

-- AddForeignKey
ALTER TABLE "org_events" ADD CONSTRAINT "org_events_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
