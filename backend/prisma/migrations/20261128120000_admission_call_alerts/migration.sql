ALTER TABLE "admission"."admissions"
  ADD COLUMN "called_at" TIMESTAMPTZ,
  ADD COLUMN "call_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "call_location" TEXT,
  ADD COLUMN "alerted_at" TIMESTAMPTZ;
