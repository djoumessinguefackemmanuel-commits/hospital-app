CREATE SCHEMA IF NOT EXISTS "hospitalisation";
CREATE TYPE "hospitalisation"."bed_status" AS ENUM ('AVAILABLE','OCCUPIED','CLEANING','OUT_OF_SERVICE');
CREATE TYPE "hospitalisation"."stay_status" AS ENUM ('PENDING_BED','ADMITTED','DISCHARGED');
CREATE TYPE "hospitalisation"."movement_type" AS ENUM ('ASSIGN','TRANSFER','RELEASE');

-- Pavillons / unités d'hospitalisation
CREATE TABLE "hospitalisation"."wards" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "code" TEXT NOT NULL, "name" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "wards_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "wards_etablissement_id_code_key" ON "hospitalisation"."wards"("etablissement_id","code");

CREATE TABLE "hospitalisation"."rooms" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "ward_id" UUID NOT NULL, "code" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "rooms_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rooms_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "hospitalisation"."wards"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "rooms_ward_id_code_key" ON "hospitalisation"."rooms"("ward_id","code");

CREATE TABLE "hospitalisation"."beds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "ward_id" UUID NOT NULL, "room_id" UUID NOT NULL, "code" TEXT NOT NULL,
  "status" "hospitalisation"."bed_status" NOT NULL DEFAULT 'AVAILABLE',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "beds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "beds_ward_id_fkey" FOREIGN KEY ("ward_id") REFERENCES "hospitalisation"."wards"("id") ON DELETE RESTRICT,
  CONSTRAINT "beds_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "hospitalisation"."rooms"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "beds_etablissement_id_code_key" ON "hospitalisation"."beds"("etablissement_id","code");
CREATE INDEX "beds_ward_id_status_idx" ON "hospitalisation"."beds"("ward_id","status");

-- Séjours : un par orientation « HOSPITALISATION » (admission_id unique = idempotence des événements)
CREATE TABLE "hospitalisation"."stays" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "reference" TEXT NOT NULL,
  "patient_id" UUID NOT NULL, "admission_id" UUID NOT NULL,
  "priority" TEXT NOT NULL DEFAULT 'NORMAL',
  "status" "hospitalisation"."stay_status" NOT NULL DEFAULT 'PENDING_BED',
  "bed_id" UUID,
  "requested_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "admitted_at" TIMESTAMPTZ, "discharged_at" TIMESTAMPTZ,
  "discharge_reason" TEXT, "discharge_note" TEXT, "discharged_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "stays_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "stays_bed_id_fkey" FOREIGN KEY ("bed_id") REFERENCES "hospitalisation"."beds"("id") ON DELETE RESTRICT,
  CONSTRAINT "stays_bed_ck" CHECK (("status" = 'PENDING_BED' AND "bed_id" IS NULL) OR ("status" = 'ADMITTED' AND "bed_id" IS NOT NULL) OR "status" = 'DISCHARGED')
);
CREATE UNIQUE INDEX "stays_etablissement_id_reference_key" ON "hospitalisation"."stays"("etablissement_id","reference");
CREATE UNIQUE INDEX "stays_admission_id_key" ON "hospitalisation"."stays"("admission_id");
CREATE INDEX "stays_etablissement_id_status_idx" ON "hospitalisation"."stays"("etablissement_id","status","requested_at");
CREATE INDEX "stays_patient_id_idx" ON "hospitalisation"."stays"("patient_id");
-- Filets de sécurité : un lit n'héberge qu'un séjour en cours ; un patient n'a qu'un séjour actif.
CREATE UNIQUE INDEX "stays_one_active_per_bed" ON "hospitalisation"."stays"("bed_id") WHERE "status" = 'ADMITTED';
CREATE UNIQUE INDEX "stays_one_active_per_patient" ON "hospitalisation"."stays"("patient_id") WHERE "status" IN ('PENDING_BED','ADMITTED');

-- Journal des mouvements (affectation, transfert, libération)
CREATE TABLE "hospitalisation"."bed_movements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL, "stay_id" UUID NOT NULL, "patient_id" UUID NOT NULL,
  "type" "hospitalisation"."movement_type" NOT NULL,
  "from_bed_id" UUID, "to_bed_id" UUID, "reason" TEXT,
  "occurred_at" TIMESTAMPTZ NOT NULL, "by_user_id" UUID NOT NULL,
  CONSTRAINT "bed_movements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bed_movements_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "hospitalisation"."stays"("id") ON DELETE RESTRICT
);
CREATE INDEX "bed_movements_stay_id_occurred_at_idx" ON "hospitalisation"."bed_movements"("stay_id","occurred_at");

CREATE TABLE "hospitalisation"."stay_counters" (
  "etablissement_id" UUID NOT NULL, "year" INTEGER NOT NULL, "last" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "stay_counters_pkey" PRIMARY KEY ("etablissement_id","year")
);
