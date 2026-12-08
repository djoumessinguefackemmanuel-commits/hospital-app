-- Séparée de la suivante : une nouvelle valeur d'enum ne peut pas être utilisée dans la même transaction.
ALTER TYPE "hospitalisation"."stay_status" ADD VALUE IF NOT EXISTS 'CANCELLED';
