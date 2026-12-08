-- Raspberry Pi attendance terminals: two NEW tables only; no existing table is altered.
-- CreateTable
CREATE TABLE "attendance_devices" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "office_location_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "secret_hash" TEXT,
    "activation_code_hash" TEXT,
    "activation_expires_at" TIMESTAMP(3),
    "hardware_id" TEXT,
    "app_version" TEXT,
    "last_seen_at" TIMESTAMP(3),
    "last_ip" TEXT,
    "last_health" JSONB,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_device_events" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "user_id" TEXT,
    "record_id" TEXT,
    "match_distance" DOUBLE PRECISION,
    "second_distance" DOUBLE PRECISION,
    "response_body" JSONB,
    "duration_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_device_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "attendance_devices_secret_hash_key" ON "attendance_devices"("secret_hash");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_devices_activation_code_hash_key" ON "attendance_devices"("activation_code_hash");

-- CreateIndex
CREATE INDEX "attendance_devices_org_id_idx" ON "attendance_devices"("org_id");

-- CreateIndex
CREATE INDEX "attendance_device_events_org_id_created_at_idx" ON "attendance_device_events"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "attendance_device_events_user_id_created_at_idx" ON "attendance_device_events"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_device_events_device_id_idempotency_key_key" ON "attendance_device_events"("device_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "attendance_devices" ADD CONSTRAINT "attendance_devices_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_devices" ADD CONSTRAINT "attendance_devices_office_location_id_fkey" FOREIGN KEY ("office_location_id") REFERENCES "office_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_device_events" ADD CONSTRAINT "attendance_device_events_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "attendance_devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

