-- AlterTable
ALTER TABLE "users" ADD COLUMN     "personalization_notice_at" TIMESTAMP(3),
ALTER COLUMN "personalization_enabled" SET DEFAULT true;


-- Product decision (2026-12-14): personalization is a core feature and on for everyone. Each user is told once,
-- on their next chat, and can turn it off. Suggestions still need the user's confirmation before being saved.
UPDATE "users" SET "personalization_enabled" = true;
