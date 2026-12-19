-- CreateTable
CREATE TABLE "Examination" (
    "id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "active" UUID,

    CONSTRAINT "Examination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Centre" (
    "exam" TEXT NOT NULL,
    "code" INTEGER NOT NULL,
    "district" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL,
    "ground" INTEGER NOT NULL,
    "scribes" INTEGER NOT NULL,

    CONSTRAINT "Centre_pkey" PRIMARY KEY ("exam","code")
);

-- CreateTable
CREATE TABLE "Eligible" (
    "exam" TEXT NOT NULL,
    "application" UUID NOT NULL,
    "candidate" UUID NOT NULL,
    "submitted" TIMESTAMPTZ(3) NOT NULL,
    "qualified" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "preferences" INTEGER[],
    "ground" BOOLEAN NOT NULL,
    "scribe" BOOLEAN NOT NULL,

    CONSTRAINT "Eligible_pkey" PRIMARY KEY ("exam","application")
);

-- CreateTable
CREATE TABLE "AllocationRun" (
    "id" UUID NOT NULL,
    "exam" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "request" UUID NOT NULL,
    "correlation" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "algorithm" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "lease" TIMESTAMPTZ(3),
    "created" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started" TIMESTAMPTZ(3),
    "finished" TIMESTAMPTZ(3),
    "input" TEXT,
    "output" TEXT,
    "total" INTEGER NOT NULL DEFAULT 0,
    "allocated" INTEGER NOT NULL DEFAULT 0,
    "metrics" JSONB,
    "error" TEXT,

    CONSTRAINT "AllocationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Inventory" (
    "run" UUID NOT NULL,
    "slot" INTEGER NOT NULL,
    "district" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL,
    "ground" INTEGER NOT NULL,
    "scribes" INTEGER NOT NULL,

    CONSTRAINT "Inventory_pkey" PRIMARY KEY ("run","slot")
);

-- CreateTable
CREATE TABLE "Decision" (
    "run" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "candidate" UUID NOT NULL,
    "application" UUID NOT NULL,
    "snapshot" JSONB NOT NULL,
    "slot" INTEGER,
    "seat" INTEGER,
    "capacity" INTEGER,
    "ground" INTEGER,
    "scribes" INTEGER,
    "reason" TEXT NOT NULL,

    CONSTRAINT "Decision_pkey" PRIMARY KEY ("run","attempt","candidate")
);

-- CreateIndex
CREATE UNIQUE INDEX "Examination_active_key" ON "Examination"("active");

-- CreateIndex
CREATE UNIQUE INDEX "Eligible_exam_candidate_key" ON "Eligible"("exam", "candidate");

-- CreateIndex
CREATE INDEX "AllocationRun_state_lease_idx" ON "AllocationRun"("state", "lease");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationRun_exam_version_key" ON "AllocationRun"("exam", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationRun_exam_request_key" ON "AllocationRun"("exam", "request");

-- CreateIndex
CREATE UNIQUE INDEX "AllocationRun_exam_id_key" ON "AllocationRun"("exam", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Inventory_run_slot_capacity_ground_scribes_key" ON "Inventory"("run", "slot", "capacity", "ground", "scribes");

-- CreateIndex
CREATE UNIQUE INDEX "Decision_run_attempt_slot_seat_key" ON "Decision"("run", "attempt", "slot", "seat");

-- AddForeignKey
ALTER TABLE "Centre" ADD CONSTRAINT "Centre_exam_fkey" FOREIGN KEY ("exam") REFERENCES "Examination"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Eligible" ADD CONSTRAINT "Eligible_exam_fkey" FOREIGN KEY ("exam") REFERENCES "Examination"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AllocationRun" ADD CONSTRAINT "AllocationRun_exam_fkey" FOREIGN KEY ("exam") REFERENCES "Examination"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inventory" ADD CONSTRAINT "Inventory_run_fkey" FOREIGN KEY ("run") REFERENCES "AllocationRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Decision" ADD CONSTRAINT "Decision_run_slot_capacity_ground_scribes_fkey" FOREIGN KEY ("run", "slot", "capacity", "ground", "scribes") REFERENCES "Inventory"("run", "slot", "capacity", "ground", "scribes") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Examination" ADD FOREIGN KEY (id,active) REFERENCES "AllocationRun"(exam,id);
CREATE UNIQUE INDEX one_live_job ON "AllocationRun"(exam) WHERE state IN ('QUEUED','READY','RUNNING');
ALTER TABLE "Centre" ADD CHECK (district BETWEEN 1 AND 30 AND code BETWEEN 1 AND 450 AND capacity BETWEEN 200 AND 1200 AND ground BETWEEN 0 AND capacity AND scribes BETWEEN 0 AND ground);
ALTER TABLE "Inventory" ADD CHECK (slot % 10 BETWEEN 1 AND 3 AND capacity BETWEEN 200 AND 1200 AND ground BETWEEN 0 AND capacity AND scribes BETWEEN 0 AND ground);
ALTER TABLE "Eligible" ADD CHECK (stage IN ('PAID','WAIVED') AND cardinality(preferences)=3 AND version>0);
ALTER TABLE "Decision" ADD FOREIGN KEY(run) REFERENCES "AllocationRun"(id),
 ADD CHECK ((slot IS NULL AND seat IS NULL AND reason='NO_COMPATIBLE_SEAT') OR
 (slot IS NOT NULL AND seat IS NOT NULL AND capacity IS NOT NULL AND ground IS NOT NULL AND scribes IS NOT NULL
 AND seat BETWEEN 1 AND capacity AND (NOT (snapshot->>5)::boolean OR seat<=ground)
 AND (NOT (snapshot->>6)::boolean OR seat<=scribes)));
