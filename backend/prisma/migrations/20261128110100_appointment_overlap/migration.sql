-- Un patient arrivé occupe toujours son créneau : la contrainte couvre BOOKED et ARRIVED.
ALTER TABLE "consultation"."appointments" DROP CONSTRAINT "appointments_no_overlap";
ALTER TABLE "consultation"."appointments" ADD CONSTRAINT "appointments_no_overlap"
  EXCLUDE USING gist ("practitioner_id" WITH =, tstzrange("starts_at", "ends_at") WITH &&) WHERE ("status" IN ('BOOKED','ARRIVED'));
