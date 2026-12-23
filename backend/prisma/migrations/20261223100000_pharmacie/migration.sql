CREATE SCHEMA IF NOT EXISTS "pharmacie";
CREATE TYPE "pharmacie"."prescription_status" AS ENUM ('PRESCRIBED','VALIDATED','REJECTED','PARTIALLY_DISPENSED','DISPENSED','CANCELLED');
CREATE TYPE "pharmacie"."interaction_level" AS ENUM ('CONTRAINDICATION','NOT_RECOMMENDED','PRECAUTION');
CREATE TYPE "pharmacie"."dispensation_status" AS ENUM ('AWAITING_COUNTERSIGN','DONE');
CREATE TYPE "pharmacie"."movement_direction" AS ENUM ('IN','OUT');

CREATE TABLE "pharmacie"."medicaments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "code" TEXT NOT NULL, "name" TEXT NOT NULL, "form" TEXT NOT NULL, "strength" TEXT,
  "unit" TEXT NOT NULL, "narcotic" BOOLEAN NOT NULL DEFAULT false, "min_stock" INTEGER NOT NULL DEFAULT 0, "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "medicaments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "medicaments_min_stock_ck" CHECK ("min_stock" >= 0)
);
CREATE UNIQUE INDEX "medicaments_etablissement_id_code_key" ON "pharmacie"."medicaments"("etablissement_id","code");

-- Paire ordonnée (a < b) : une interaction n'existe qu'une fois, quel que soit le sens
CREATE TABLE "pharmacie"."interactions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "medicament_a_id" UUID NOT NULL, "medicament_b_id" UUID NOT NULL,
  "level" "pharmacie"."interaction_level" NOT NULL, "note" TEXT,
  CONSTRAINT "interactions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "interactions_order_ck" CHECK ("medicament_a_id" < "medicament_b_id"),
  CONSTRAINT "interactions_a_fkey" FOREIGN KEY ("medicament_a_id") REFERENCES "pharmacie"."medicaments"("id") ON DELETE CASCADE,
  CONSTRAINT "interactions_b_fkey" FOREIGN KEY ("medicament_b_id") REFERENCES "pharmacie"."medicaments"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX "interactions_medicament_a_id_medicament_b_id_key" ON "pharmacie"."interactions"("medicament_a_id","medicament_b_id");

CREATE TABLE "pharmacie"."stock_lots" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "medicament_id" UUID NOT NULL, "lot_number" TEXT NOT NULL, "expiry_date" DATE NOT NULL, "quantity" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "stock_lots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_lots_quantity_ck" CHECK ("quantity" >= 0),
  CONSTRAINT "stock_lots_medicament_id_fkey" FOREIGN KEY ("medicament_id") REFERENCES "pharmacie"."medicaments"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "stock_lots_medicament_id_lot_number_key" ON "pharmacie"."stock_lots"("medicament_id","lot_number");
CREATE INDEX "stock_lots_medicament_id_expiry_date_idx" ON "pharmacie"."stock_lots"("medicament_id","expiry_date");

-- Journal des mouvements : jamais modifié
CREATE TABLE "pharmacie"."stock_movements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "lot_id" UUID NOT NULL, "direction" "pharmacie"."movement_direction" NOT NULL, "quantity" INTEGER NOT NULL,
  "reason" TEXT NOT NULL, "reference" TEXT, "by_user_id" UUID NOT NULL, "at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stock_movements_quantity_ck" CHECK ("quantity" > 0),
  CONSTRAINT "stock_movements_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "pharmacie"."stock_lots"("id") ON DELETE RESTRICT
);
CREATE INDEX "stock_movements_lot_id_at_idx" ON "pharmacie"."stock_movements"("lot_id","at");

CREATE TABLE "pharmacie"."prescriptions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "reference" TEXT NOT NULL, "patient_id" UUID NOT NULL, "prescriber_id" UUID NOT NULL,
  "status" "pharmacie"."prescription_status" NOT NULL DEFAULT 'PRESCRIBED',
  "source_type" TEXT, "source_id" UUID, "note" TEXT,
  "validated_by" UUID, "validated_at" TIMESTAMPTZ, "warnings" JSONB,
  "rejected_by" UUID, "rejected_at" TIMESTAMPTZ, "reject_reason" TEXT,
  "cancelled_by" UUID, "cancelled_at" TIMESTAMPTZ, "cancel_reason" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "prescriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prescriptions_sod_ck" CHECK ("validated_by" IS NULL OR "validated_by" <> "prescriber_id"),
  CONSTRAINT "prescriptions_validated_ck" CHECK ("status" NOT IN ('VALIDATED','PARTIALLY_DISPENSED','DISPENSED') OR ("validated_by" IS NOT NULL AND "validated_at" IS NOT NULL)),
  CONSTRAINT "prescriptions_rejected_ck" CHECK ("status" <> 'REJECTED' OR "reject_reason" IS NOT NULL),
  CONSTRAINT "prescriptions_cancelled_ck" CHECK ("status" <> 'CANCELLED' OR ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL)),
  CONSTRAINT "prescriptions_source_ck" CHECK (("source_type" IS NULL AND "source_id" IS NULL) OR ("source_type" IN ('CONSULTATION','STAY','EMERGENCY') AND "source_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "prescriptions_etablissement_id_reference_key" ON "pharmacie"."prescriptions"("etablissement_id","reference");
CREATE INDEX "prescriptions_patient_id_status_idx" ON "pharmacie"."prescriptions"("patient_id","status");
CREATE INDEX "prescriptions_etablissement_id_status_created_at_idx" ON "pharmacie"."prescriptions"("etablissement_id","status","created_at");

CREATE TABLE "pharmacie"."prescription_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "prescription_id" UUID NOT NULL, "medicament_id" UUID NOT NULL,
  "medicament_name" TEXT NOT NULL, "unit" TEXT NOT NULL, "narcotic" BOOLEAN NOT NULL,
  "dosage" TEXT NOT NULL, "duration_days" INTEGER, "instructions" TEXT,
  "quantity_prescribed" INTEGER NOT NULL, "quantity_dispensed" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "prescription_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prescription_lines_qty_ck" CHECK ("quantity_prescribed" > 0 AND "quantity_dispensed" >= 0 AND "quantity_dispensed" <= "quantity_prescribed"),
  CONSTRAINT "prescription_lines_prescription_id_fkey" FOREIGN KEY ("prescription_id") REFERENCES "pharmacie"."prescriptions"("id") ON DELETE RESTRICT,
  CONSTRAINT "prescription_lines_medicament_id_fkey" FOREIGN KEY ("medicament_id") REFERENCES "pharmacie"."medicaments"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "prescription_lines_prescription_id_medicament_id_key" ON "pharmacie"."prescription_lines"("prescription_id","medicament_id");

-- Une dispensation de stupéfiant attend la contre-signature d'un second pharmacien avant toute sortie de stock
CREATE TABLE "pharmacie"."dispensations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "prescription_id" UUID NOT NULL, "idempotency_key" TEXT NOT NULL,
  "status" "pharmacie"."dispensation_status" NOT NULL, "requested" JSONB NOT NULL,
  "dispensed_by" UUID NOT NULL, "countersigned_by" UUID, "countersigned_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "done_at" TIMESTAMPTZ,
  CONSTRAINT "dispensations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dispensations_countersign_ck" CHECK ("countersigned_by" IS NULL OR "countersigned_by" <> "dispensed_by"),
  CONSTRAINT "dispensations_prescription_id_fkey" FOREIGN KEY ("prescription_id") REFERENCES "pharmacie"."prescriptions"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "dispensations_etablissement_id_idempotency_key_key" ON "pharmacie"."dispensations"("etablissement_id","idempotency_key");
CREATE INDEX "dispensations_prescription_id_idx" ON "pharmacie"."dispensations"("prescription_id");

CREATE TABLE "pharmacie"."dispensation_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "dispensation_id" UUID NOT NULL, "line_id" UUID NOT NULL, "lot_id" UUID NOT NULL, "quantity" INTEGER NOT NULL,
  CONSTRAINT "dispensation_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dispensation_items_quantity_ck" CHECK ("quantity" > 0),
  CONSTRAINT "dispensation_items_dispensation_id_fkey" FOREIGN KEY ("dispensation_id") REFERENCES "pharmacie"."dispensations"("id") ON DELETE RESTRICT,
  CONSTRAINT "dispensation_items_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "pharmacie"."prescription_lines"("id") ON DELETE RESTRICT,
  CONSTRAINT "dispensation_items_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "pharmacie"."stock_lots"("id") ON DELETE RESTRICT
);
CREATE INDEX "dispensation_items_dispensation_id_idx" ON "pharmacie"."dispensation_items"("dispensation_id");

CREATE TABLE "pharmacie"."prescription_counters" (
  "etablissement_id" UUID NOT NULL, "year" INTEGER NOT NULL, "last" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "prescription_counters_pkey" PRIMARY KEY ("etablissement_id","year")
);
