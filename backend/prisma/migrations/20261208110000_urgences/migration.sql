CREATE SCHEMA IF NOT EXISTS "urgences";
CREATE TYPE "urgences"."visit_status" AS ENUM ('WAITING_TRIAGE','TRIAGED','IN_CARE','CLOSED');
CREATE TYPE "urgences"."visit_outcome" AS ENUM ('HOSPITALISATION','HOME','TRANSFER_OUT','DECEASED','LEFT_WITHOUT_CARE');

-- Passage aux urgences. Identité provisoire possible tant que le patient n'est pas identifié (arrivée vitale, inconscient…).
CREATE TABLE "urgences"."visits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "reference" TEXT NOT NULL,
  "patient_id" UUID, "provisional_identity" TEXT,
  "complaint" TEXT NOT NULL,
  "vital" BOOLEAN NOT NULL DEFAULT false,
  "status" "urgences"."visit_status" NOT NULL DEFAULT 'WAITING_TRIAGE',
  "triage_level" SMALLINT, "triaged_at" TIMESTAMPTZ, "triaged_by" UUID,
  "location" TEXT,
  "care_started_at" TIMESTAMPTZ, "care_by" UUID,
  "outcome" "urgences"."visit_outcome", "outcome_note" TEXT, "closed_at" TIMESTAMPTZ, "closed_by" UUID,
  "arrived_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "triage_alerted_at" TIMESTAMPTZ, "care_alerted_at" TIMESTAMPTZ,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "visits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "visits_identity_ck" CHECK ("patient_id" IS NOT NULL OR "provisional_identity" IS NOT NULL),
  CONSTRAINT "visits_level_ck" CHECK ("triage_level" IS NULL OR "triage_level" BETWEEN 1 AND 5),
  CONSTRAINT "visits_state_ck" CHECK (
    ("status" = 'WAITING_TRIAGE' AND "triage_level" IS NULL)
    OR ("status" IN ('TRIAGED','IN_CARE') AND "triage_level" IS NOT NULL)
    OR ("status" = 'CLOSED' AND "outcome" IS NOT NULL))
);
CREATE UNIQUE INDEX "visits_etablissement_id_reference_key" ON "urgences"."visits"("etablissement_id","reference");
CREATE INDEX "visits_etablissement_id_status_arrived_at_idx" ON "urgences"."visits"("etablissement_id","status","arrived_at");
CREATE INDEX "visits_patient_id_idx" ON "urgences"."visits"("patient_id");

-- Historique des évaluations (un re-triage ajoute une ligne)
CREATE TABLE "urgences"."triages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "visit_id" UUID NOT NULL,
  "level" SMALLINT NOT NULL, "complaint" TEXT NOT NULL, "vitals" JSONB NOT NULL DEFAULT '{}',
  "by_user_id" UUID NOT NULL, "at" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "triages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "triages_level_ck" CHECK ("level" BETWEEN 1 AND 5),
  CONSTRAINT "triages_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "urgences"."visits"("id") ON DELETE RESTRICT
);
CREATE INDEX "triages_visit_id_at_idx" ON "urgences"."triages"("visit_id","at");

CREATE TABLE "urgences"."visit_counters" (
  "etablissement_id" UUID NOT NULL, "year" INTEGER NOT NULL, "last" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "visit_counters_pkey" PRIMARY KEY ("etablissement_id","year")
);
