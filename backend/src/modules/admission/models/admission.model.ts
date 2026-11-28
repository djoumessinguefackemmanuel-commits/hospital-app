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
}

export interface AdmissionActor {
  userId: string;
  etablissementId: string;
  permissions: string[];
  correlationId?: string;
}
