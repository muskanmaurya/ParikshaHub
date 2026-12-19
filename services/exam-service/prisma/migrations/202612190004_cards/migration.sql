-- CreateTable
CREATE TABLE "CardCampaign" (
    "run" UUID NOT NULL,
    "synthetic" BOOLEAN NOT NULL,
    "origin" TEXT NOT NULL,
    "correlation" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'GENERATING',
    "expected" INTEGER NOT NULL,
    "queued" INTEGER NOT NULL DEFAULT 0,
    "ready" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "cursor" UUID,
    "created" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished" TIMESTAMPTZ(3),

    CONSTRAINT "CardCampaign_pkey" PRIMARY KEY ("run")
);

-- CreateTable
CREATE TABLE "CardJob" (
    "run" UUID NOT NULL,
    "part" INTEGER NOT NULL,
    "size" INTEGER NOT NULL,
    "first" UUID NOT NULL,
    "last" UUID NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "due" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fence" UUID,
    "error" TEXT,
    "object" TEXT,
    "digest" TEXT,
    "bytes" INTEGER,
    "done" TIMESTAMPTZ(3),

    CONSTRAINT "CardJob_pkey" PRIMARY KEY ("run","part")
);

-- CreateTable
CREATE TABLE "AdmitCard" (
    "run" UUID NOT NULL,
    "part" INTEGER NOT NULL,
    "candidate" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "photoHash" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "start" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "invalidated" TIMESTAMPTZ(3),

    CONSTRAINT "AdmitCard_pkey" PRIMARY KEY ("run","candidate")
);

-- CreateTable
CREATE TABLE "CardFailure" (
    "id" SERIAL NOT NULL,
    "run" UUID NOT NULL,
    "part" INTEGER NOT NULL,
    "attempt" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CardFailure_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CardJob_object_key" ON "CardJob"("object");

-- CreateIndex
CREATE INDEX "CardJob_run_state_due_idx" ON "CardJob"("run", "state", "due");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_token_key" ON "AdmitCard"("token");

-- AddForeignKey
ALTER TABLE "CardCampaign" ADD CONSTRAINT "CardCampaign_run_fkey" FOREIGN KEY ("run") REFERENCES "AllocationRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CardJob" ADD CONSTRAINT "CardJob_run_fkey" FOREIGN KEY ("run") REFERENCES "CardCampaign"("run") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdmitCard" ADD CONSTRAINT "AdmitCard_run_part_fkey" FOREIGN KEY ("run", "part") REFERENCES "CardJob"("run", "part") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CardCampaign" ADD CHECK(expected>0 AND ready>=0 AND failed>=0 AND ready+failed<=queued AND queued<=expected);
ALTER TABLE "CardJob" ADD CHECK(size>0 AND attempts>=0 AND (state<>'READY' OR (object IS NOT NULL AND digest IS NOT NULL AND bytes>0)));
ALTER TABLE "AdmitCard" ADD CHECK(start>=0 AND bytes>0);
