-- Séjour annulé : demande de lit devenue sans objet (ex. doublon après fusion de dossiers).
ALTER TABLE "hospitalisation"."stays" ADD COLUMN "cancel_reason" TEXT, ADD COLUMN "cancelled_at" TIMESTAMPTZ;
ALTER TABLE "hospitalisation"."stays" DROP CONSTRAINT "stays_bed_ck";
ALTER TABLE "hospitalisation"."stays" ADD CONSTRAINT "stays_bed_ck" CHECK (
  ("status" = 'PENDING_BED' AND "bed_id" IS NULL) OR ("status" = 'ADMITTED' AND "bed_id" IS NOT NULL) OR "status" IN ('DISCHARGED','CANCELLED')
);
