-- CreateTable
CREATE TABLE "personalization_runs" (
    "id" UUID NOT NULL,
    "run_date" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "started_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3),
    "duration_ms" INTEGER,
    "watermark_from" TIMESTAMP(3),
    "watermark_to" TIMESTAMP(3) NOT NULL,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "error_summary" TEXT,

    CONSTRAINT "personalization_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "personalization_runs_idempotency_key_key" ON "personalization_runs"("idempotency_key");

-- CreateIndex
CREATE INDEX "personalization_runs_status_watermark_to_idx" ON "personalization_runs"("status", "watermark_to");

