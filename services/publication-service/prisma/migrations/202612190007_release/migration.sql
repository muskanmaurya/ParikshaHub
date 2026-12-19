-- CreateTable
CREATE TABLE "Edition" (
    "id" UUID NOT NULL,
    "exam" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,

    CONSTRAINT "Edition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Result" (
    "edition" UUID NOT NULL,
    "candidate" UUID NOT NULL,
    "cents" INTEGER NOT NULL,
    "rank" INTEGER NOT NULL,
    "explanation" JSONB NOT NULL,

    CONSTRAINT "Result_pkey" PRIMARY KEY ("edition","candidate")
);

-- CreateTable
CREATE TABLE "Schedule" (
    "edition" UUID NOT NULL,
    "reviewer" UUID NOT NULL,
    "releaseAt" TIMESTAMPTZ(3) NOT NULL,
    "created" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Schedule_pkey" PRIMARY KEY ("edition")
);

-- CreateIndex
CREATE UNIQUE INDEX "Edition_exam_version_key" ON "Edition"("exam", "version");

-- CreateIndex
CREATE INDEX "Result_candidate_idx" ON "Result"("candidate");

-- CreateIndex
CREATE UNIQUE INDEX "Result_edition_rank_key" ON "Result"("edition", "rank");

-- AddForeignKey
ALTER TABLE "Result" ADD CONSTRAINT "Result_edition_fkey" FOREIGN KEY ("edition") REFERENCES "Edition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Schedule" ADD CONSTRAINT "Schedule_edition_fkey" FOREIGN KEY ("edition") REFERENCES "Edition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Result" ADD CHECK(rank>0);
ALTER TABLE "Edition" ADD CHECK(total>0 AND version>0);
CREATE FUNCTION immutable_result() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Immutable result history'; END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON "Result" FOR EACH ROW EXECUTE FUNCTION immutable_result();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON "Edition" FOR EACH ROW EXECUTE FUNCTION immutable_result();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON "Schedule" FOR EACH ROW EXECUTE FUNCTION immutable_result();
