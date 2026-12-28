-- Médicaments : famille de génériques, allergènes, dose maximale par jour
ALTER TABLE "pharmacie"."medicaments"
  ADD COLUMN "generic_group" TEXT, ADD COLUMN "allergen_tags" TEXT[] NOT NULL DEFAULT '{}', ADD COLUMN "max_daily_dose" DOUBLE PRECISION,
  ADD CONSTRAINT "medicaments_max_dose_ck" CHECK ("max_daily_dose" IS NULL OR "max_daily_dose" > 0);
CREATE INDEX "medicaments_etablissement_id_generic_group_idx" ON "pharmacie"."medicaments"("etablissement_id","generic_group");

-- Ordonnance révisée : la nouvelle remplace l'ancienne (une seule révision par ordonnance)
ALTER TABLE "pharmacie"."prescriptions" ADD COLUMN "replaces_id" UUID,
  ADD CONSTRAINT "prescriptions_replaces_id_fkey" FOREIGN KEY ("replaces_id") REFERENCES "pharmacie"."prescriptions"("id") ON DELETE RESTRICT;
CREATE UNIQUE INDEX "prescriptions_replaces_id_key" ON "pharmacie"."prescriptions"("replaces_id");

-- Posologie structurée, substitution, dérogation motivée du prescripteur
ALTER TABLE "pharmacie"."prescription_lines"
  ADD COLUMN "dose_per_intake" DOUBLE PRECISION, ADD COLUMN "times_per_day" INTEGER,
  ADD COLUMN "no_substitution" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "override_reason" TEXT,
  ADD CONSTRAINT "prescription_lines_dose_ck" CHECK (("dose_per_intake" IS NULL AND "times_per_day" IS NULL) OR ("dose_per_intake" > 0 AND "times_per_day" BETWEEN 1 AND 24));

-- Médicament réellement délivré (peut différer du prescrit en cas de substitution)
ALTER TABLE "pharmacie"."dispensation_items" ADD COLUMN "medicament_id" UUID;
UPDATE "pharmacie"."dispensation_items" i SET "medicament_id" = l."medicament_id" FROM "pharmacie"."prescription_lines" l WHERE l."id" = i."line_id";
ALTER TABLE "pharmacie"."dispensation_items" ALTER COLUMN "medicament_id" SET NOT NULL,
  ADD CONSTRAINT "dispensation_items_medicament_id_fkey" FOREIGN KEY ("medicament_id") REFERENCES "pharmacie"."medicaments"("id") ON DELETE RESTRICT;

ALTER TABLE "pharmacie"."stock_lots" ADD COLUMN "expiry_alerted_at" TIMESTAMPTZ;

-- Approvisionnement d'un service (dotation, hors patient)
CREATE TYPE "pharmacie"."ward_request_status" AS ENUM ('REQUESTED','FULFILLED','REJECTED');
CREATE TABLE "pharmacie"."ward_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "reference" TEXT NOT NULL, "service" TEXT NOT NULL,
  "status" "pharmacie"."ward_request_status" NOT NULL DEFAULT 'REQUESTED',
  "requested_by" UUID NOT NULL, "note" TEXT,
  "handled_by" UUID, "handled_at" TIMESTAMPTZ, "reject_reason" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "ward_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ward_requests_sod_ck" CHECK ("handled_by" IS NULL OR "handled_by" <> "requested_by"),
  CONSTRAINT "ward_requests_rejected_ck" CHECK ("status" <> 'REJECTED' OR "reject_reason" IS NOT NULL)
);
CREATE UNIQUE INDEX "ward_requests_etablissement_id_reference_key" ON "pharmacie"."ward_requests"("etablissement_id","reference");
CREATE INDEX "ward_requests_etablissement_id_status_idx" ON "pharmacie"."ward_requests"("etablissement_id","status");
CREATE TABLE "pharmacie"."ward_request_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "request_id" UUID NOT NULL, "medicament_id" UUID NOT NULL, "medicament_name" TEXT NOT NULL, "quantity" INTEGER NOT NULL,
  CONSTRAINT "ward_request_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ward_request_lines_quantity_ck" CHECK ("quantity" > 0),
  CONSTRAINT "ward_request_lines_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "pharmacie"."ward_requests"("id") ON DELETE RESTRICT,
  CONSTRAINT "ward_request_lines_medicament_id_fkey" FOREIGN KEY ("medicament_id") REFERENCES "pharmacie"."medicaments"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "ward_request_lines_request_id_medicament_id_key" ON "pharmacie"."ward_request_lines"("request_id","medicament_id");
CREATE TABLE "pharmacie"."ward_request_counters" (
  "etablissement_id" UUID NOT NULL, "year" INTEGER NOT NULL, "last" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ward_request_counters_pkey" PRIMARY KEY ("etablissement_id","year")
);
