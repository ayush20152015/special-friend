-- pgvector for semantic memory/lore retrieval (Render Postgres and the local pgvector image provide it).
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "CandidateStatus" AS ENUM ('pending', 'confirmed', 'rejected', 'expired');

-- AlterTable
ALTER TABLE "character_lore" ADD COLUMN     "embedding" vector(768),
ADD COLUMN     "embedding_model" TEXT;

-- AlterTable
ALTER TABLE "user_memories" ADD COLUMN     "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1,
ADD COLUMN     "embedding" vector(768),
ADD COLUMN     "embedding_model" TEXT,
ADD COLUMN     "last_confirmed_at" TIMESTAMP(3),
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'chat',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "personalization_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "user_memory_revisions" (
    "id" TEXT NOT NULL,
    "memory_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "previous_text" TEXT NOT NULL,
    "new_text" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_memory_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_memory_candidates" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "candidate_text" TEXT NOT NULL,
    "normalized_text" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "evidence_message_id" TEXT,
    "related_memory_id" TEXT,
    "status" "CandidateStatus" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "decided_at" TIMESTAMP(3),

    CONSTRAINT "user_memory_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_memory_revisions_memory_id_version_idx" ON "user_memory_revisions"("memory_id", "version");

-- CreateIndex
CREATE INDEX "user_memory_candidates_user_id_status_idx" ON "user_memory_candidates"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "user_memory_candidates_user_id_normalized_text_key" ON "user_memory_candidates"("user_id", "normalized_text");

-- AddForeignKey
ALTER TABLE "user_memory_revisions" ADD CONSTRAINT "user_memory_revisions_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "user_memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_memory_revisions" ADD CONSTRAINT "user_memory_revisions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_memory_candidates" ADD CONSTRAINT "user_memory_candidates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Provenance for memories saved before this migration: all were stated explicitly by the user.
UPDATE "user_memories" SET "source" = CASE WHEN "category" = 'web' THEN 'web' ELSE 'chat' END,
                           "last_confirmed_at" = "created_at";

-- No vector index on purpose: retrieval filters by user_id first (at most 100 memories per user) and the
-- lore table is tiny, so an exact scan is fast and always correct.
