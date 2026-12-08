export type BedStatus = 'AVAILABLE' | 'OCCUPIED' | 'CLEANING' | 'OUT_OF_SERVICE';
export type StayStatus = 'PENDING_BED' | 'ADMITTED' | 'DISCHARGED' | 'CANCELLED';
export type MovementType = 'ASSIGN' | 'TRANSFER' | 'RELEASE';

export interface WardRecord { id: string; etablissementId: string; code: string; name: string }
export interface RoomRecord { id: string; etablissementId: string; wardId: string; code: string }
export interface BedRecord { id: string; etablissementId: string; wardId: string; roomId: string; code: string; status: BedStatus }

export interface StayRecord {
  id: string;
  etablissementId: string;
  reference: string;
  patientId: string;
  admissionId: string;
  priority: string;
  status: StayStatus;
  bedId: string | null;
  requestedAt: Date;
  admittedAt: Date | null;
  dischargedAt: Date | null;
  dischargeReason: string | null;
  dischargeNote: string | null;
  dischargedBy: string | null;
  cancelReason: string | null;
  cancelledAt: Date | null;
}

export interface NewStay {
  etablissementId: string;
  reference: string;
  patientId: string;
  admissionId: string;
  priority: string;
  requestedAt: Date;
}

export interface NewMovement {
  etablissementId: string;
  stayId: string;
  patientId: string;
  type: MovementType;
  fromBedId?: string;
  toBedId?: string;
  reason?: string;
  occurredAt: Date;
  byUserId: string;
}

export interface MovementRecord extends NewMovement { id: string }

export interface PendingStay extends StayRecord { waitingMinutes: number }

export interface WardOccupancy {
  wardId: string;
  code: string;
  name: string;
  total: number;
  available: number;
  occupied: number;
  cleaning: number;
  outOfService: number;
  /** Lits occupés / lits en service (hors « hors service »), en pourcentage. */
  occupancyRate: number;
}

export interface HospiActor {
  userId: string;
  etablissementId: string;
  permissions: string[];
  correlationId?: string;
}

export interface StayFilter { status?: StayStatus; patientId?: string; wardId?: string }
export interface BedFilter { wardId?: string; status?: BedStatus }
