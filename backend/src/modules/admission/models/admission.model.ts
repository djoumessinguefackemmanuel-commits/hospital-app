export type AdmissionStatus = 'WAITING' | 'ORIENTED' | 'COMPLETED' | 'CANCELLED';
export type Priority = 'NORMAL' | 'URGENT' | 'VITAL';

export interface AdmissionRecord {
  id: string;
  etablissementId: string;
  reference: string;
  patientId: string;
  appointmentId: string | null;
  reason: string;
  priority: Priority;
  status: AdmissionStatus;
  destination: string | null;
  documentsProvided: string[];
  note: string | null;
  arrivedAt: Date;
  orientedAt: Date | null;
  orientedBy: string | null;
  closedAt: Date | null;
  cancelReason: string | null;
  calledAt: Date | null;
  callCount: number;
  callLocation: string | null;
  alertedAt: Date | null;
  createdBy: string;
}

export interface NewAdmission {
  etablissementId: string;
  reference: string;
  patientId: string;
  appointmentId?: string;
  reason: string;
  priority: Priority;
  documentsProvided: string[];
  note?: string;
  arrivedAt: Date;
  createdBy: string;
}

export interface QueueEntry extends AdmissionRecord {
  waitingMinutes: number;
  missingDocuments: string[];
  /** Durée cible selon la priorité (minutes) et dépassement éventuel. */
  waitTargetMin: number;
  overdue: boolean;
  overdueByMin: number;
}

/** Entrée de l'écran de salle d'attente : références uniquement, aucun nom ni donnée médicale. */
export interface DisplayEntry {
  reference: string;
  priority: Priority;
  status: AdmissionStatus;
  waitingMinutes: number;
  called: boolean;
  location: string | null;
}

export interface AdmissionActor {
  userId: string;
  etablissementId: string;
  permissions: string[];
  correlationId?: string;
}
