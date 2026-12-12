-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "behaviour" JSONB;

-- CreateTable
CREATE TABLE "user_behavior_profiles" (
    "user_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "preferences" JSONB NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_behavior_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "profile_change_logs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "profile_version" INTEGER NOT NULL,
    "field" TEXT NOT NULL,
    "old_value" JSONB,
    "new_value" JSONB NOT NULL,
    "source" TEXT NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_change_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_feedback_events" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "message_id" TEXT,
    "kind" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_feedback_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "profile_change_logs_user_id_created_at_idx" ON "profile_change_logs"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "user_feedback_events_user_id_created_at_idx" ON "user_feedback_events"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "user_behavior_profiles" ADD CONSTRAINT "user_behavior_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_change_logs" ADD CONSTRAINT "profile_change_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_feedback_events" ADD CONSTRAINT "user_feedback_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_feedback_events" ADD CONSTRAINT "user_feedback_events_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

