CREATE SCHEMA IF NOT EXISTS "laboratoire";
CREATE TYPE "laboratoire"."order_status" AS ENUM ('ORDERED','COLLECTED','RECEIVED','REJECTED','IN_ANALYSIS','RESULTED','VALIDATED');
CREATE TYPE "laboratoire"."order_priority" AS ENUM ('ROUTINE','URGENT','STAT');
CREATE TYPE "laboratoire"."result_flag" AS ENUM ('NORMAL','LOW','HIGH','CRITICAL_LOW','CRITICAL_HIGH');
CREATE TYPE "laboratoire"."range_sex" AS ENUM ('M','F');

-- Catalogue des analyses
CREATE TABLE "laboratoire"."analytes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "code" TEXT NOT NULL, "name" TEXT NOT NULL, "unit" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "analytes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "analytes_etablissement_id_code_key" ON "laboratoire"."analytes"("etablissement_id","code");

-- Valeurs de référence par sexe et tranche d'âge (en jours)
CREATE TABLE "laboratoire"."analyte_ranges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "analyte_id" UUID NOT NULL,
  "sex" "laboratoire"."range_sex",
  "age_min_days" INTEGER NOT NULL DEFAULT 0, "age_max_days" INTEGER,
  "low" DOUBLE PRECISION, "high" DOUBLE PRECISION,
  CONSTRAINT "analyte_ranges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "analyte_ranges_age_ck" CHECK ("age_min_days" >= 0 AND ("age_max_days" IS NULL OR "age_max_days" >= "age_min_days")),
  CONSTRAINT "analyte_ranges_bounds_ck" CHECK (("low" IS NOT NULL OR "high" IS NOT NULL) AND ("low" IS NULL OR "high" IS NULL OR "low" <= "high")),
  CONSTRAINT "analyte_ranges_analyte_id_fkey" FOREIGN KEY ("analyte_id") REFERENCES "laboratoire"."analytes"("id") ON DELETE CASCADE
);
CREATE INDEX "analyte_ranges_analyte_id_idx" ON "laboratoire"."analyte_ranges"("analyte_id");

-- Demande d'analyses (un échantillon par demande)
CREATE TABLE "laboratoire"."orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "reference" TEXT NOT NULL,
  "patient_id" UUID NOT NULL, "ordered_by" UUID NOT NULL,
  "priority" "laboratoire"."order_priority" NOT NULL DEFAULT 'ROUTINE',
  "status" "laboratoire"."order_status" NOT NULL DEFAULT 'ORDERED',
  "clinical_note" TEXT,
  "collection_count" INTEGER NOT NULL DEFAULT 0, "sample_barcode" TEXT,
  "collected_at" TIMESTAMPTZ, "collected_by" UUID,
  "received_at" TIMESTAMPTZ, "received_by" UUID,
  "rejected_at" TIMESTAMPTZ, "rejected_by" UUID, "rejection_reason" TEXT,
  "validated_at" TIMESTAMPTZ, "validated_by" UUID, "auto_validated" BOOLEAN NOT NULL DEFAULT false,
  "critical_alerted_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "orders_validated_ck" CHECK ("status" <> 'VALIDATED' OR ("validated_at" IS NOT NULL AND ("validated_by" IS NOT NULL OR "auto_validated"))),
  CONSTRAINT "orders_rejected_ck" CHECK ("status" <> 'REJECTED' OR "rejection_reason" IS NOT NULL)
);
CREATE UNIQUE INDEX "orders_etablissement_id_reference_key" ON "laboratoire"."orders"("etablissement_id","reference");
CREATE UNIQUE INDEX "orders_etablissement_id_sample_barcode_key" ON "laboratoire"."orders"("etablissement_id","sample_barcode");
CREATE INDEX "orders_etablissement_id_status_created_at_idx" ON "laboratoire"."orders"("etablissement_id","status","created_at");
CREATE INDEX "orders_patient_id_idx" ON "laboratoire"."orders"("patient_id");

-- Lignes de la demande ; nom et unité sont figés à la prescription
CREATE TABLE "laboratoire"."order_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL, "analyte_id" UUID NOT NULL,
  "analyte_code" TEXT NOT NULL, "analyte_name" TEXT NOT NULL, "unit" TEXT NOT NULL,
  "value" DOUBLE PRECISION, "flag" "laboratoire"."result_flag", "comment" TEXT,
  "entered_by" UUID, "entered_at" TIMESTAMPTZ,
  CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_items_value_ck" CHECK (("value" IS NULL AND "flag" IS NULL AND "entered_by" IS NULL) OR ("value" IS NOT NULL AND "flag" IS NOT NULL AND "entered_by" IS NOT NULL AND "entered_at" IS NOT NULL)),
  CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "laboratoire"."orders"("id") ON DELETE RESTRICT,
  CONSTRAINT "order_items_analyte_id_fkey" FOREIGN KEY ("analyte_id") REFERENCES "laboratoire"."analytes"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "order_items_order_id_analyte_id_key" ON "laboratoire"."order_items"("order_id","analyte_id");

CREATE TABLE "laboratoire"."order_counters" (
  "etablissement_id" UUID NOT NULL, "year" INTEGER NOT NULL, "last" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "order_counters_pkey" PRIMARY KEY ("etablissement_id","year")
);
