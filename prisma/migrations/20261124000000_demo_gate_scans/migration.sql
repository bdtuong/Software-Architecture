CREATE TYPE "DemoScanOutcome" AS ENUM ('RECORDED', 'ALREADY_IN', 'ALREADY_OUT', 'NOT_INSIDE');

CREATE TABLE "demo_gate_scans" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "qr_id" UUID NOT NULL,
    "qr_hash" VARCHAR(64) NOT NULL,
    "employee_id" VARCHAR(128) NOT NULL,
    "factory" "Factory" NOT NULL,
    "gate_id" VARCHAR(128) NOT NULL,
    "direction" "AttendanceDirection" NOT NULL,
    "outcome" "DemoScanOutcome" NOT NULL,
    "record_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "demo_gate_scans_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "demo_gate_scans_request_id_key" ON "demo_gate_scans"("request_id");
CREATE UNIQUE INDEX "demo_gate_scans_qr_id_key" ON "demo_gate_scans"("qr_id");
CREATE INDEX "demo_gate_scans_employee_id_factory_created_at_idx" ON "demo_gate_scans"("employee_id", "factory", "created_at" DESC);
