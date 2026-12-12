-- CreateEnum
CREATE TYPE "MessageSource" AS ENUM ('chat', 'proactive');

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "source" "MessageSource" NOT NULL DEFAULT 'chat';

-- AlterTable
ALTER TABLE "relationship_states" ADD COLUMN     "counted_day" TEXT,
ADD COLUMN     "counted_today" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "last_lore_at" TIMESTAMP(3),
ADD COLUMN     "last_mood" TEXT,
ADD COLUMN     "messages_since_summary" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "stage_started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "turns_since_lore" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "scheduled_messages" ADD COLUMN     "detail" TEXT,
ADD COLUMN     "sent_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "scheduled_messages_user_id_scheduled_at_idx" ON "scheduled_messages"("user_id", "scheduled_at");

