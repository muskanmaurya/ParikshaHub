-- CreateTable
CREATE TABLE "ScanHub" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ScanHub_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScanBatch" (
    "id" UUID NOT NULL,
    "exam" TEXT NOT NULL,
    "run" UUID NOT NULL,
    "hub" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "total" INTEGER NOT NULL,
    "accepted" INTEGER NOT NULL DEFAULT 0,
    "created" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed" TIMESTAMPTZ(3),

    CONSTRAINT "ScanBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScanReceipt" (
    "batch" UUID NOT NULL,
    "hub" TEXT NOT NULL,
    "sheet" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScanReceipt_pkey" PRIMARY KEY ("batch","sheet")
);

-- CreateTable
CREATE TABLE "AnswerSheet" (
    "id" UUID NOT NULL,
    "exam" TEXT NOT NULL,
    "run" UUID NOT NULL,
    "candidate" UUID NOT NULL,
    "shift" INTEGER NOT NULL,
    "object" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "correlation" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'STORED',
    "answers" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "due" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fence" UUID,
    "created" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed" TIMESTAMPTZ(3),

    CONSTRAINT "AnswerSheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScanAudit" (
    "id" BIGSERIAL NOT NULL,
    "batch" UUID,
    "hub" TEXT,
    "candidate" UUID,
    "sheet" UUID,
    "action" TEXT NOT NULL,
    "correlation" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScanAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheet_object_key" ON "AnswerSheet"("object");

-- CreateIndex
CREATE INDEX "AnswerSheet_state_due_idx" ON "AnswerSheet"("state", "due");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheet_exam_candidate_key" ON "AnswerSheet"("exam", "candidate");

-- CreateIndex
CREATE INDEX "ScanAudit_batch_action_idx" ON "ScanAudit"("batch", "action");

-- AddForeignKey
ALTER TABLE "ScanBatch" ADD CONSTRAINT "ScanBatch_hub_fkey" FOREIGN KEY ("hub") REFERENCES "ScanHub"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScanReceipt" ADD CONSTRAINT "ScanReceipt_batch_fkey" FOREIGN KEY ("batch") REFERENCES "ScanBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScanReceipt" ADD CONSTRAINT "ScanReceipt_hub_fkey" FOREIGN KEY ("hub") REFERENCES "ScanHub"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScanReceipt" ADD CONSTRAINT "ScanReceipt_sheet_fkey" FOREIGN KEY ("sheet") REFERENCES "AnswerSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ScanBatch" ADD CHECK(total>0 AND accepted BETWEEN 0 AND total AND ((completed IS NOT NULL) = (accepted=total)));
ALTER TABLE "AnswerSheet" ADD CHECK(shift BETWEEN 1 AND 3 AND bytes>0 AND attempts>=0);
INSERT INTO "ScanHub" (id) SELECT 'hub-' || i FROM generate_series(1,30) i;
