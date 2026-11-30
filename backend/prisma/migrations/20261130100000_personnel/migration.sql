CREATE SCHEMA IF NOT EXISTS "personnel";

-- Profil de contact d'un agent : où et comment le prévenir (alertes internes). Une ligne par utilisateur.
CREATE TABLE "personnel"."staff_profiles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "etablissement_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "job_title" TEXT,
  "alert_email" TEXT,
  "phone" TEXT,
  "channels" TEXT[] NOT NULL DEFAULT ARRAY['EMAIL'],
  "alerts_enabled" BOOLEAN NOT NULL DEFAULT true,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "staff_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "staff_profiles_channels_ck" CHECK ("channels" <@ ARRAY['EMAIL','SMS'])
);
CREATE UNIQUE INDEX "staff_profiles_user_id_key" ON "personnel"."staff_profiles"("user_id");
CREATE INDEX "staff_profiles_etablissement_id_idx" ON "personnel"."staff_profiles"("etablissement_id");
