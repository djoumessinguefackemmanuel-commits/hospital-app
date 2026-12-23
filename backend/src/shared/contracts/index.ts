/**
 * Contrats partagés : interfaces que les modules déclarent et que la racine de composition
 * (src/app.ts) branche. C'est le SEUL moyen, avec les événements, pour qu'un module utilise
 * un autre module (docs/00-conventions.md §5).
 */

/** Contexte transactionnel opaque : chaque repository sait le convertir. */
export type Tx = unknown;

export interface UnitOfWork {
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

// ── Événements ────────────────────────────────────────────────────────────────

export interface DomainEvent<T = unknown> {
  eventId: string;
  type: string;
  occurredAt: string;
  actorId?: string;
  etablissementId?: string;
  correlationId?: string;
  data: T;
}

export interface EventInput<T = unknown> {
  type: string;
  data: T;
  actorId?: string;
  etablissementId?: string;
  correlationId?: string;
}

export interface EventPublisher {
  /** Écrit l'événement dans l'outbox, dans la transaction `tx` si fournie. */
  publish<T>(input: EventInput<T>, tx?: Tx): Promise<DomainEvent<T>>;
}

export const EventTypes = {
  PARAMETRE_UPDATED: 'parametre.updated',
  USER_LOGGED_IN: 'user.logged_in',
  USER_LOCKED: 'user.locked',
  USER_CREATED: 'user.created',
  MFA_FAILED: 'mfa.failed',
  ROLE_GRANTED: 'role.granted',
  ROLE_REVOKED: 'role.revoked',
  PATIENT_CREATED: 'patient.created',
  PATIENT_UPDATED: 'patient.updated',
  PATIENT_MERGED: 'patient.merged',
  RDV_CREATED: 'rdv.created',
  RDV_CANCELLED: 'rdv.cancelled',
  PATIENT_ADMITTED: 'patient.admitted',
  PATIENT_ORIENTED: 'patient.oriented',
  ADMISSION_CANCELLED: 'admission.cancelled',
  RDV_ARRIVED: 'rdv.arrived',
  PATIENT_CALLED: 'patient.called',
  ADMISSION_WAIT_EXCEEDED: 'admission.wait_exceeded',
  STAY_BED_ASSIGNED: 'stay.bed_assigned',
  STAY_TRANSFERRED: 'stay.transferred',
  STAY_DISCHARGED: 'stay.discharged',
  STAY_CANCELLED: 'stay.cancelled',
  EMERGENCY_TRIAGED: 'emergency.triaged',
  EMERGENCY_DELAY_EXCEEDED: 'emergency.delay_exceeded',
  EMERGENCY_CLOSED: 'emergency.closed',
  STAY_MERGE_CONFLICT: 'stay.merge_conflict',
  LAB_SAMPLE_COLLECTED: 'lab.sample.collected',
  LAB_RESULT_READY: 'lab.result.ready',
  ALERT_CRITICAL: 'alert.critical',
  PRESCRIPTION_CREATED: 'prescription.created',
  PRESCRIPTION_VALIDATED: 'prescription.validated',
  PRESCRIPTION_REJECTED: 'prescription.rejected',
  PHARMACIE_DISPENSED: 'pharmacie.dispensed',
  PHARMACIE_COUNTERSIGN_REQUESTED: 'pharmacie.countersign_requested',
  STOCK_LOW: 'stock.low',
  ALERT_CRITICAL_UNACKNOWLEDGED: 'alert.critical_unacknowledged',
  LAB_RESULT_CORRECTED: 'lab.result.corrected',
} as const;

// ── Paramétrage ───────────────────────────────────────────────────────────────

export interface SettingScope {
  etablissementId?: string;
  serviceId?: string;
  roleCode?: string;
}

/** Lecture d'un paramètre : implémenté par le module parametrage. */
export interface SettingsReader {
  get<T>(code: string, scope?: SettingScope): Promise<T>;
}

// ── Accès (RBAC + ABAC) ───────────────────────────────────────────────────────

export interface UserAccess {
  userId: string;
  email: string;
  etablissementId: string;
  serviceId?: string;
  roles: string[];
  permissions: string[];
  active: boolean;
}

/** Résolution des droits d'un utilisateur : implémenté par le module auth. */
export interface AccessProvider {
  getAccess(userId: string): Promise<UserAccess | null>;
}

// ── Audit ─────────────────────────────────────────────────────────────────────

export type AuditResult = 'SUCCESS' | 'DENIED' | 'FAILURE';

export interface AuditEntry {
  etablissementId?: string;
  userId?: string;
  action: string;
  resource: string;
  resourceId?: string;
  patientId?: string;
  result: AuditResult;
  ip?: string;
  userAgent?: string;
  correlationId?: string;
  details?: Record<string, unknown>;
}

export interface AuditWriter {
  write(entry: AuditEntry): Promise<void>;
}

// ── Patients ──────────────────────────────────────────────────────────────────

/** Existence et visibilité d'un patient pour un appelant : implémenté par le module patients. */
export interface PatientDirectory {
  isAccessible(patientId: string, actor: { etablissementId: string; permissions: string[] }): Promise<boolean>;
}

/** Données démographiques utiles à l'interprétation clinique (valeurs de référence) : implémenté par le module patients. */
export interface PatientDemographics {
  get(patientId: string, etablissementId: string): Promise<{ birthDate: Date; sex: 'M' | 'F' | 'OTHER' | 'UNKNOWN'; lastName: string; firstName: string; mrn: string } | null>;
}

export type EncounterType = 'CONSULTATION' | 'STAY' | 'EMERGENCY';

/** Un contexte de soins (consultation, séjour, passage aux urgences) existe-t-il pour ce patient ? Assemblé par app.ts. */
export interface EncounterLookup {
  belongsTo(type: EncounterType, id: string, patientId: string, etablissementId: string): Promise<boolean>;
}

// ── Contact patient ───────────────────────────────────────────────────────────

export interface PatientContact {
  email?: string;
  phone?: string;
}

/** Coordonnées de contact d'un patient (suit les dossiers fusionnés) : implémenté par le module patients. */
export interface ContactDirectory {
  getContact(patientId: string, etablissementId: string): Promise<PatientContact | null>;
}

// ── Rendez-vous (pour l'accueil) ──────────────────────────────────────────────

export interface AppointmentForCheckIn {
  patientId: string;
  startsAt: Date;
  status: string;
}

/** Lecture d'un rendez-vous pour l'enregistrement à l'arrivée : implémenté par le module consultation. */
export interface AppointmentLookup {
  findForCheckIn(appointmentId: string, etablissementId: string): Promise<AppointmentForCheckIn | null>;
}

// ── Personnel (alertes internes) ──────────────────────────────────────────────

export type StaffChannel = 'EMAIL' | 'SMS';

/** Où et comment joindre un agent pour une alerte. */
export interface StaffContact {
  userId: string;
  email?: string;
  phone?: string;
  channels: StaffChannel[];
}

/** Agents à prévenir pour une permission donnée : assemblé par app.ts à partir d'auth et de personnel. */
export interface StaffDirectory {
  contactsWithPermission(permission: string, etablissementId: string): Promise<StaffContact[]>;
  /** Contact d'un agent précis (ex. le prescripteur d'une analyse) ; null si le compte est inactif ou les alertes coupées. */
  contactForUser(userId: string, etablissementId: string): Promise<StaffContact | null>;
}

/** Utilisateurs actifs détenant une permission (et leur e-mail de compte) : implémenté par le module auth. */
export interface UserDirectory {
  activeUsersWithPermission(permission: string, etablissementId: string): Promise<{ userId: string; email: string }[]>;
  findActiveUser(userId: string, etablissementId: string): Promise<{ userId: string; email: string } | null>;
}

export interface StaffProfileView {
  userId: string;
  alertEmail?: string;
  phone?: string;
  channels: StaffChannel[];
  alertsEnabled: boolean;
}

/** Profils de contact des agents : implémenté par le module personnel. */
export interface StaffProfileBook {
  profilesFor(userIds: string[], etablissementId: string): Promise<StaffProfileView[]>;
}
