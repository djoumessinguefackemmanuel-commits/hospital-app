ALTER TABLE "notifications"."notifications" ALTER COLUMN "patient_id" DROP NOT NULL;
ALTER TABLE "notifications"."notifications" ADD COLUMN "recipient" TEXT;
ALTER TABLE "notifications"."notifications" ADD CONSTRAINT "notifications_target_ck" CHECK ("patient_id" IS NOT NULL OR "recipient" IS NOT NULL);
