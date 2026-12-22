-- Annulation, rattachement à un contexte de soins, accusé de réception des valeurs critiques, corrections après validation
ALTER TABLE "laboratoire"."orders"
  ADD COLUMN "cancelled_at" TIMESTAMPTZ, ADD COLUMN "cancelled_by" UUID, ADD COLUMN "cancel_reason" TEXT,
  ADD COLUMN "source_type" TEXT, ADD COLUMN "source_id" UUID,
  ADD COLUMN "critical_ack_at" TIMESTAMPTZ, ADD COLUMN "critical_ack_by" UUID, ADD COLUMN "critical_escalated_at" TIMESTAMPTZ,
  ADD COLUMN "corrected_at" TIMESTAMPTZ;
ALTER TABLE "laboratoire"."orders"
  ADD CONSTRAINT "orders_cancelled_ck" CHECK ("status" <> 'CANCELLED' OR ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL)),
  ADD CONSTRAINT "orders_source_ck" CHECK (("source_type" IS NULL AND "source_id" IS NULL) OR ("source_type" IN ('CONSULTATION','STAY','EMERGENCY') AND "source_id" IS NOT NULL));
CREATE INDEX "orders_source_type_source_id_idx" ON "laboratoire"."orders"("source_type","source_id");
CREATE INDEX "orders_etablissement_id_critical_alerted_at_idx" ON "laboratoire"."orders"("etablissement_id","critical_alerted_at");

-- Historique des corrections d'un résultat validé (la valeur d'origine n'est jamais perdue)
CREATE TABLE "laboratoire"."result_corrections" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL, "item_id" UUID NOT NULL, "analyte_code" TEXT NOT NULL,
  "old_value" DOUBLE PRECISION NOT NULL, "old_flag" "laboratoire"."result_flag" NOT NULL,
  "new_value" DOUBLE PRECISION NOT NULL, "new_flag" "laboratoire"."result_flag" NOT NULL,
  "reason" TEXT NOT NULL, "by_user_id" UUID NOT NULL, "at" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "result_corrections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "result_corrections_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "laboratoire"."orders"("id") ON DELETE RESTRICT,
  CONSTRAINT "result_corrections_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "laboratoire"."order_items"("id") ON DELETE RESTRICT
);
CREATE INDEX "result_corrections_order_id_at_idx" ON "laboratoire"."result_corrections"("order_id","at");
