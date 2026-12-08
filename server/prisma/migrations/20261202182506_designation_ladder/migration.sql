-- CreateTable
CREATE TABLE "designations" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "designations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "designations_org_id_level_idx" ON "designations"("org_id", "level");

-- CreateIndex
CREATE UNIQUE INDEX "designations_org_id_name_key" ON "designations"("org_id", "name");

-- AddForeignKey
ALTER TABLE "designations" ADD CONSTRAINT "designations_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
