export type VisitStatus = 'WAITING_TRIAGE' | 'TRIAGED' | 'IN_CARE' | 'CLOSED';
export type VisitOutcome = 'HOSPITALISATION' | 'HOME' | 'TRANSFER_OUT' | 'DECEASED' | 'LEFT_WITHOUT_CARE';
/** 1 = vital (déchocage) … 5 = non urgent. */
export type TriageLevel = 1 | 2 | 3 | 4 | 5;

export interface Vitals {
  pulse?: number;
  systolic?: number;
  diastolic?: number;
  spo2?: number;
  temperature?: number;
  respiratoryRate?: number;
  /** Douleur 0–10. */
  pain?: number;
}

export interface VisitRecord {
  id: string;
  etablissementId: string;
  reference: string;
  patientId: string | null;
  provisionalIdentity: string | null;
  complaint: string;
  vital: boolean;
  status: VisitStatus;
  triageLevel: number | null;
  triagedAt: Date | null;
  triagedBy: string | null;
  location: string | null;
  careStartedAt: Date | null;
  careBy: string | null;
  outcome: VisitOutcome | null;
  outcomeNote: string | null;
  closedAt: Date | null;
  closedBy: string | null;
  arrivedAt: Date;
  triageAlertedAt: Date | null;
  careAlertedAt: Date | null;
  createdBy: string;
}

export interface NewVisit {
  etablissementId: string;
  reference: string;
  patientId?: string;
  provisionalIdentity?: string;
  complaint: string;
  vital: boolean;
  arrivedAt: Date;
  createdBy: string;
}

export interface TriageRecord {
  id: string;
  visitId: string;
  level: number;
  complaint: string;
  vitals: Vitals;
  byUserId: string;
  at: Date;
}

/** Ligne du tableau de bord : aucune identité, uniquement la référence et le suivi des délais. */
export interface BoardEntry {
  id: string;
  reference: string;
  status: VisitStatus;
  triageLevel: number | null;
  vital: boolean;
  location: string | null;
  waitingMinutes: number;
  /** Délai cible applicable à l'étape en cours (attente de triage ou de prise en charge). */
  targetMin: number | null;
  overdue: boolean;
  overdueByMin: number;
  identified: boolean;
}

export interface UrgencesActor {
  userId: string;
  etablissementId: string;
  permissions: string[];
  correlationId?: string;
}

export interface VisitFilter { status?: VisitStatus; patientId?: string }
