export type OrderStatus = 'ORDERED' | 'COLLECTED' | 'RECEIVED' | 'REJECTED' | 'IN_ANALYSIS' | 'RESULTED' | 'VALIDATED';
export type OrderPriority = 'ROUTINE' | 'URGENT' | 'STAT';
export type ResultFlag = 'NORMAL' | 'LOW' | 'HIGH' | 'CRITICAL_LOW' | 'CRITICAL_HIGH';
export type RangeSex = 'M' | 'F';

export interface AnalyteRange {
  id: string;
  analyteId: string;
  sex: RangeSex | null;
  ageMinDays: number;
  ageMaxDays: number | null;
  low: number | null;
  high: number | null;
}

export interface AnalyteRecord {
  id: string;
  etablissementId: string;
  code: string;
  name: string;
  unit: string;
  active: boolean;
  ranges?: AnalyteRange[];
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  analyteId: string;
  analyteCode: string;
  analyteName: string;
  unit: string;
  value: number | null;
  flag: ResultFlag | null;
  comment: string | null;
  enteredBy: string | null;
  enteredAt: Date | null;
}

export interface OrderRecord {
  id: string;
  etablissementId: string;
  reference: string;
  patientId: string;
  orderedBy: string;
  priority: OrderPriority;
  status: OrderStatus;
  clinicalNote: string | null;
  collectionCount: number;
  sampleBarcode: string | null;
  collectedAt: Date | null;
  collectedBy: string | null;
  receivedAt: Date | null;
  receivedBy: string | null;
  rejectedAt: Date | null;
  rejectedBy: string | null;
  rejectionReason: string | null;
  validatedAt: Date | null;
  validatedBy: string | null;
  autoValidated: boolean;
  criticalAlertedAt: Date | null;
  createdAt: Date;
  items?: OrderItemRecord[];
}

export interface OrderFilter { status?: OrderStatus; patientId?: string; priority?: OrderPriority }

export interface LabActor {
  userId: string;
  etablissementId: string;
  permissions: string[];
  correlationId?: string;
}
