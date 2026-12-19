-- CreateTable
CREATE TABLE "ScoreInput" (
    "sheet" UUID NOT NULL,
    "recognition" INTEGER NOT NULL DEFAULT 1,
    "digest" TEXT NOT NULL,
    "responses" TEXT[],
    "event" UUID NOT NULL,

    CONSTRAINT "ScoreInput_pkey" PRIMARY KEY ("sheet")
);

-- CreateTable
CREATE TABLE "Calculation" (
    "id" UUID NOT NULL,
    "exam" TEXT NOT NULL,
    "run" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "request" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "reviewer" UUID NOT NULL,
    "correlation" TEXT NOT NULL,
    "roster" JSONB NOT NULL,
    "formula" TEXT NOT NULL,
    "final" BOOLEAN NOT NULL,
    "total" INTEGER NOT NULL,
    "done" INTEGER NOT NULL DEFAULT 0,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "due" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fence" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished" TIMESTAMPTZ(3),
    "stats" JSONB,

    CONSTRAINT "Calculation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaperKey" (
    "calculation" UUID NOT NULL,
    "shift" INTEGER NOT NULL,
    "choices" TEXT[],

    CONSTRAINT "PaperKey_pkey" PRIMARY KEY ("calculation","shift")
);

-- CreateTable
CREATE TABLE "RawScore" (
    "calculation" UUID NOT NULL,
    "sheet" UUID NOT NULL,
    "candidate" UUID NOT NULL,
    "shift" INTEGER NOT NULL,
    "correct" INTEGER NOT NULL,
    "incorrect" INTEGER NOT NULL,
    "blank" INTEGER NOT NULL,
    "dropped" INTEGER NOT NULL,
    "quarters" INTEGER NOT NULL,
    "detail" INTEGER[],

    CONSTRAINT "RawScore_pkey" PRIMARY KEY ("calculation","sheet")
);

-- CreateTable
CREATE TABLE "Merit" (
    "calculation" UUID NOT NULL,
    "candidate" UUID NOT NULL,
    "cents" INTEGER NOT NULL,
    "rank" INTEGER NOT NULL,

    CONSTRAINT "Merit_pkey" PRIMARY KEY ("calculation","candidate")
);

-- CreateIndex
CREATE UNIQUE INDEX "ScoreInput_event_key" ON "ScoreInput"("event");

-- CreateIndex
CREATE UNIQUE INDEX "Calculation_request_key" ON "Calculation"("request");

-- CreateIndex
CREATE INDEX "Calculation_state_due_idx" ON "Calculation"("state", "due");

-- CreateIndex
CREATE UNIQUE INDEX "Calculation_exam_version_key" ON "Calculation"("exam", "version");

-- CreateIndex
CREATE UNIQUE INDEX "RawScore_calculation_candidate_key" ON "RawScore"("calculation", "candidate");

-- CreateIndex
CREATE UNIQUE INDEX "Merit_calculation_rank_key" ON "Merit"("calculation", "rank");

-- AddForeignKey
ALTER TABLE "ScoreInput" ADD CONSTRAINT "ScoreInput_sheet_fkey" FOREIGN KEY ("sheet") REFERENCES "AnswerSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaperKey" ADD CONSTRAINT "PaperKey_calculation_fkey" FOREIGN KEY ("calculation") REFERENCES "Calculation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RawScore" ADD CONSTRAINT "RawScore_calculation_fkey" FOREIGN KEY ("calculation") REFERENCES "Calculation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RawScore" ADD CONSTRAINT "RawScore_sheet_fkey" FOREIGN KEY ("sheet") REFERENCES "ScoreInput"("sheet") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RawScore" ADD CONSTRAINT "RawScore_calculation_shift_fkey" FOREIGN KEY ("calculation", "shift") REFERENCES "PaperKey"("calculation", "shift") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Merit" ADD CONSTRAINT "Merit_calculation_fkey" FOREIGN KEY ("calculation") REFERENCES "Calculation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "RawScore" ADD CHECK (correct+incorrect+blank+dropped=150 AND quarters=4*(correct+dropped)-incorrect AND cardinality(detail)=150);
ALTER TABLE "PaperKey" ADD CHECK (shift BETWEEN 1 AND 3 AND cardinality(choices)=150);
ALTER TABLE "ScoreInput" ADD CHECK (cardinality(responses)=150);
ALTER TABLE "Calculation" ADD CHECK (total>0 AND done BETWEEN 0 AND total AND length(trim(reason))>0 AND (state<>'COMPLETE' OR (done=total AND stats IS NOT NULL)));
CREATE FUNCTION guard_marks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='Calculation' AND TG_OP='UPDATE' THEN
    IF OLD.state NOT IN ('COMPLETE','SUPERSEDED') AND
      (to_jsonb(NEW)-ARRAY['done','due','state','attempts','error','finished','fence','stats']) =
      (to_jsonb(OLD)-ARRAY['done','due','state','attempts','error','finished','fence','stats']) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Immutable evaluation evidence';
END $$;
CREATE TRIGGER immutable BEFORE DELETE OR UPDATE ON "ScoreInput" FOR EACH ROW EXECUTE FUNCTION guard_marks();
CREATE TRIGGER immutable BEFORE DELETE OR UPDATE ON "Calculation" FOR EACH ROW EXECUTE FUNCTION guard_marks();
CREATE TRIGGER immutable BEFORE DELETE OR UPDATE ON "PaperKey" FOR EACH ROW EXECUTE FUNCTION guard_marks();
CREATE TRIGGER immutable BEFORE DELETE OR UPDATE ON "RawScore" FOR EACH ROW EXECUTE FUNCTION guard_marks();
CREATE TRIGGER immutable BEFORE DELETE OR UPDATE ON "Merit" FOR EACH ROW EXECUTE FUNCTION guard_marks();
