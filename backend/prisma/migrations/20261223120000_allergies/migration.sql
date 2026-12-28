CREATE TYPE "patients"."allergy_severity" AS ENUM ('MILD','MODERATE','SEVERE');
CREATE TYPE "patients"."allergy_status" AS ENUM ('ACTIVE','ENTERED_IN_ERROR');

-- Une allergie n'est jamais supprimée : une saisie erronée est marquée comme telle
CREATE TABLE "patients"."allergies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "patient_id" UUID NOT NULL, "allergen_code" TEXT NOT NULL, "label" TEXT NOT NULL,
  "severity" "patients"."allergy_severity" NOT NULL,
  "status" "patients"."allergy_status" NOT NULL DEFAULT 'ACTIVE',
  "recorded_by" UUID NOT NULL, "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "error_by" UUID, "error_at" TIMESTAMPTZ, "error_reason" TEXT,
  CONSTRAINT "allergies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "allergies_error_ck" CHECK ("status" <> 'ENTERED_IN_ERROR' OR ("error_by" IS NOT NULL AND "error_at" IS NOT NULL AND "error_reason" IS NOT NULL)),
  CONSTRAINT "allergies_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patients"."patients"("id") ON DELETE RESTRICT
);
CREATE INDEX "allergies_patient_id_status_idx" ON "patients"."allergies"("patient_id","status");
-- Une même allergie active n'est déclarée qu'une fois par patient
CREATE UNIQUE INDEX "allergies_patient_active_code_key" ON "patients"."allergies"("patient_id","allergen_code") WHERE "status" = 'ACTIVE';
