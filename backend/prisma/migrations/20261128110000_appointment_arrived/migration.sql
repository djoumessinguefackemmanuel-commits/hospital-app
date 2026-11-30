-- Séparée de la migration suivante : une nouvelle valeur d'enum ne peut pas être utilisée dans la même transaction.
ALTER TYPE "consultation"."appointment_status" ADD VALUE IF NOT EXISTS 'ARRIVED';
