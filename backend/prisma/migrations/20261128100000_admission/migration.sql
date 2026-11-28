CREATE SCHEMA IF NOT EXISTS "admission";
CREATE TYPE "admission"."admission_status" AS ENUM ('WAITING','ORIENTED','COMPLETED','CANCELLED');
CREATE TYPE "admission"."admission_priority" AS ENUM ('NORMAL','URGENT','VITAL');

CREATE TABLE "admission"."admissions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "reference" TEXT NOT NULL,
  "patient_id" UUID NOT NULL, "appointment_id" UUID,
  "reason" TEXT NOT NULL,
  "priority" "admission"."admission_priority" NOT NULL DEFAULT 'NORMAL',
  "status" "admission"."admission_status" NOT NULL DEFAULT 'WAITING',
  "destination" TEXT,
  "documents_provided" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "note" TEXT,
  "arrived_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "oriented_at" TIMESTAMPTZ, "oriented_by" UUID, "closed_at" TIMESTAMPTZ, "cancel_reason" TEXT,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "admissions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admissions_etablissement_id_reference_key" ON "admission"."admissions"("etablissement_id","reference");
CREATE INDEX "admissions_etablissement_id_status_arrived_at_idx" ON "admission"."admissions"("etablissement_id","status","arrived_at");
CREATE INDEX "admissions_patient_id_idx" ON "admission"."admissions"("patient_id");

CREATE TABLE "admission"."admission_counters" (
  "etablissement_id" UUID NOT NULL, "year" INTEGER NOT NULL, "last" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "admission_counters_pkey" PRIMARY KEY ("etablissement_id","year")
);
