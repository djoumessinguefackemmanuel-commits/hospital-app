CREATE SCHEMA IF NOT EXISTS "soins_infirmiers";
CREATE TYPE "soins_infirmiers"."care_task_status" AS ENUM ('PENDING','ADMINISTERED','MISSED','REFUSED','CANCELLED');

-- Ordonnance suivie par les soins : acteurs du circuit, pour la séparation des tâches
CREATE TABLE "soins_infirmiers"."care_prescriptions" (
  "prescription_id" UUID NOT NULL, "etablissement_id" UUID NOT NULL, "patient_id" UUID NOT NULL, "reference" TEXT NOT NULL,
  "prescriber_id" UUID NOT NULL, "validated_by" UUID NOT NULL, "dispensers" UUID[] NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "care_prescriptions_pkey" PRIMARY KEY ("prescription_id")
);
CREATE INDEX "care_prescriptions_patient_id_idx" ON "soins_infirmiers"."care_prescriptions"("patient_id");

-- Quantité délivrée par ligne et pas encore administrée : on ne donne que ce qui a été dispensé
CREATE TABLE "soins_infirmiers"."care_supplies" (
  "line_id" UUID NOT NULL, "prescription_id" UUID NOT NULL, "available" DOUBLE PRECISION NOT NULL DEFAULT 0,
  CONSTRAINT "care_supplies_pkey" PRIMARY KEY ("line_id"),
  CONSTRAINT "care_supplies_available_ck" CHECK ("available" >= 0),
  CONSTRAINT "care_supplies_prescription_id_fkey" FOREIGN KEY ("prescription_id") REFERENCES "soins_infirmiers"."care_prescriptions"("prescription_id") ON DELETE RESTRICT
);

CREATE TABLE "soins_infirmiers"."care_tasks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "patient_id" UUID NOT NULL, "prescription_id" UUID NOT NULL, "line_id" UUID NOT NULL,
  "medicament_name" TEXT NOT NULL, "unit" TEXT NOT NULL, "dose_amount" DOUBLE PRECISION NOT NULL, "scheduled_at" TIMESTAMPTZ NOT NULL,
  "status" "soins_infirmiers"."care_task_status" NOT NULL DEFAULT 'PENDING',
  "done_by" UUID, "done_at" TIMESTAMPTZ, "dose_given" DOUBLE PRECISION, "note" TEXT,
  CONSTRAINT "care_tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "care_tasks_dose_ck" CHECK ("dose_amount" > 0),
  CONSTRAINT "care_tasks_done_ck" CHECK ("status" NOT IN ('ADMINISTERED','REFUSED') OR ("done_by" IS NOT NULL AND "done_at" IS NOT NULL)),
  CONSTRAINT "care_tasks_given_ck" CHECK ("status" <> 'ADMINISTERED' OR ("dose_given" IS NOT NULL AND "dose_given" > 0)),
  CONSTRAINT "care_tasks_prescription_id_fkey" FOREIGN KEY ("prescription_id") REFERENCES "soins_infirmiers"."care_prescriptions"("prescription_id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "care_tasks_line_id_scheduled_at_key" ON "soins_infirmiers"."care_tasks"("line_id","scheduled_at");
CREATE INDEX "care_tasks_etablissement_id_status_scheduled_at_idx" ON "soins_infirmiers"."care_tasks"("etablissement_id","status","scheduled_at");
CREATE INDEX "care_tasks_patient_id_scheduled_at_idx" ON "soins_infirmiers"."care_tasks"("patient_id","scheduled_at");
