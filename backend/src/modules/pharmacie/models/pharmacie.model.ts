import type { EncounterType } from '../../../shared/contracts';

export type PrescriptionStatus = 'PRESCRIBED' | 'VALIDATED' | 'REJECTED' | 'PARTIALLY_DISPENSED' | 'DISPENSED' | 'CANCELLED';
export type InteractionLevel = 'CONTRAINDICATION' | 'NOT_RECOMMENDED' | 'PRECAUTION';
export type DispensationStatus = 'AWAITING_COUNTERSIGN' | 'DONE';

export interface MedicamentRecord {
  id: string;
  etablissementId: string;
  code: string;
  name: string;
  form: string;
  strength: string | null;
  unit: string;
  narcotic: boolean;
  minStock: number;
  active: boolean;
}

export interface InteractionRecord {
  id: string;
  medicamentAId: string;
  medicamentBId: string;
  level: InteractionLevel;
  note: string | null;
  a?: { name: string };
  b?: { name: string };
}

export interface LotRecord { id: string; medicamentId: string; lotNumber: string; expiryDate: Date; quantity: number }

export interface LineRecord {
  id: string;
  prescriptionId: string;
  medicamentId: string;
  medicamentName: string;
  unit: string;
  narcotic: boolean;
  dosage: string;
  durationDays: number | null;
  instructions: string | null;
  quantityPrescribed: number;
  quantityDispensed: number;
}

export interface DispensationRecord {
  id: string;
  etablissementId: string;
  prescriptionId: string;
  idempotencyKey: string;
  status: DispensationStatus;
  requested: { lineId: string; quantity: number }[];
  dispensedBy: string;
  countersignedBy: string | null;
  countersignedAt: Date | null;
  createdAt: Date;
  doneAt: Date | null;
  items?: { id: string; lineId: string; lotId: string; quantity: number }[];
}

export interface PrescriptionRecord {
  id: string;
  etablissementId: string;
  reference: string;
  patientId: string;
  prescriberId: string;
  status: PrescriptionStatus;
  sourceType: EncounterType | null;
  sourceId: string | null;
  note: string | null;
  validatedBy: string | null;
  validatedAt: Date | null;
  warnings: { level: InteractionLevel; between: [string, string]; note: string | null }[] | null;
  rejectedBy: string | null;
  rejectedAt: Date | null;
  rejectReason: string | null;
  cancelledBy: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  createdAt: Date;
  lines?: LineRecord[];
  dispensations?: DispensationRecord[];
}

export interface PharmaActor { userId: string; etablissementId: string; permissions: string[]; correlationId?: string }
export interface StockLine { medicament: MedicamentRecord; total: number; lots: LotRecord[] }
