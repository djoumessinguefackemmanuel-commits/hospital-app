-- Un patient arrivé occupe toujours son créneau : la contrainte couvre BOOKED et ARRIVED.
-- Sans objet si la contrainte n'a pas pu être créée (btree_gist indisponible, voir la migration consultation).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_no_overlap') THEN
    ALTER TABLE "consultation"."appointments" DROP CONSTRAINT "appointments_no_overlap";
    ALTER TABLE "consultation"."appointments" ADD CONSTRAINT "appointments_no_overlap"
      EXCLUDE USING gist ("practitioner_id" WITH =, tstzrange("starts_at", "ends_at") WITH &&) WHERE ("status" IN ('BOOKED','ARRIVED'));
  END IF;
END $$;
