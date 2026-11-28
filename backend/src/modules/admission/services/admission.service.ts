import { AppError, BusinessRuleError, ConflictError, NotFoundError } from '../../../core/errors/app-error';
import { EventTypes, type AppointmentLookup, type DomainEvent, type EventPublisher, type PatientDirectory, type SettingsReader, type UnitOfWork } from '../../../shared/contracts';
import type { CreateAdmissionDto, OrientDto } from '../dtos/admission.dto';
import type { AdmissionActor, AdmissionRecord, AdmissionStatus, QueueEntry } from '../models/admission.model';
import type { AdmissionRepository } from '../repositories/admission.repository';

const RANK = { VITAL: 0, URGENT: 1, NORMAL: 2 } as const;
const MIN = 60_000;

export class AdmissionService {
  constructor(
    private readonly repo: AdmissionRepository,
    private readonly uow: UnitOfWork,
    private readonly events: EventPublisher,
    private readonly settings: SettingsReader,
    private readonly patients: PatientDirectory,
    private readonly appointments: AppointmentLookup,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async missingDocs(provided: string[], etablissementId: string): Promise<string[]> {
    const required = await this.settings.get<string[]>('admission.required_documents', { etablissementId });
    return required.filter((d) => !provided.includes(d));
  }

  /** Enregistre l'arrivée d'un patient (avec ou sans rendez-vous) et le place en file d'attente. */
  async admit(input: CreateAdmissionDto, actor: AdmissionActor): Promise<AdmissionRecord & { missingDocuments: string[] }> {
    const scope = { etablissementId: actor.etablissementId };
    if (!(await this.patients.isAccessible(input.patientId, actor))) throw new NotFoundError('Dossier introuvable', 'patient_not_found');
    const reasons = await this.settings.get<string[]>('admission.reasons', scope);
    if (!reasons.includes(input.reason)) throw new BusinessRuleError(`Motif d'admission inconnu : ${input.reason}`, 'invalid_reason');

    const now = this.clock();
    if (input.appointmentId) {
      const appt = await this.appointments.findForCheckIn(input.appointmentId, actor.etablissementId);
      if (!appt || appt.patientId !== input.patientId) throw new NotFoundError('Rendez-vous introuvable pour ce patient', 'appointment_not_found');
      if (appt.status !== 'BOOKED') throw new BusinessRuleError('Ce rendez-vous n\'est plus actif', 'appointment_not_booked');
      const early = await this.settings.get<number>('admission.checkin_early_min', scope);
      const minutesBefore = (appt.startsAt.getTime() - now.getTime()) / MIN;
      if (minutesBefore > early) throw new BusinessRuleError(`Arrivée trop en avance (maximum ${early} min avant le rendez-vous)`, 'checkin_too_early');
      if (-minutesBefore > 12 * 60) throw new BusinessRuleError('Le rendez-vous date de plus de 12 h', 'checkin_too_late');
    }

    const created = await this.uow.run(async (tx) => {
      await this.repo.lockPatient(input.patientId, tx);
      if (await this.repo.findActiveForPatient(input.patientId, tx)) {
        throw new ConflictError('Ce patient a déjà une admission en cours', 'admission_active');
      }
      const year = now.getUTCFullYear();
      const seq = await this.repo.nextSequence(actor.etablissementId, year, tx);
      const admission = await this.repo.create(
        {
          etablissementId: actor.etablissementId, reference: `ADM-${year}-${String(seq).padStart(6, '0')}`, patientId: input.patientId,
          appointmentId: input.appointmentId, reason: input.reason, priority: input.priority, documentsProvided: input.documentsProvided, note: input.note,
          arrivedAt: now, createdBy: actor.userId,
        },
        tx,
      );
      await this.events.publish(
        { type: EventTypes.PATIENT_ADMITTED, data: { admissionId: admission.id, patientId: admission.patientId, appointmentId: admission.appointmentId, priority: admission.priority }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId },
        tx,
      );
      return admission;
    });
    return { ...created, missingDocuments: await this.missingDocs(created.documentsProvided, actor.etablissementId) };
  }

  private async load(id: string, actor: AdmissionActor): Promise<AdmissionRecord> {
    const a = await this.repo.findById(id);
    if (!a || a.etablissementId !== actor.etablissementId) throw new NotFoundError('Admission introuvable', 'admission_not_found');
    return a;
  }

  /** Oriente vers un service. Les pièces exigées bloquent l'orientation, sauf urgence (urgent ou vital). */
  async orient(id: string, input: OrientDto, actor: AdmissionActor): Promise<AdmissionRecord> {
    const a = await this.load(id, actor);
    if (a.status !== 'WAITING') throw new ConflictError('Cette admission n\'est plus en attente', 'admission_not_waiting');
    const destinations = await this.settings.get<string[]>('admission.destinations', { etablissementId: actor.etablissementId });
    if (!destinations.includes(input.destination)) throw new BusinessRuleError(`Destination inconnue : ${input.destination}`, 'invalid_destination');

    const provided = [...new Set([...a.documentsProvided, ...input.documentsProvided])];
    const missing = (await this.settings.get<string[]>('admission.required_documents', { etablissementId: actor.etablissementId })).filter((d) => !provided.includes(d));
    if (missing.length > 0 && a.priority === 'NORMAL') {
      throw new AppError(422, 'documents_missing', 'Pièces manquantes', 'Pièces exigées manquantes', { missingDocuments: missing });
    }

    const now = this.clock();
    await this.uow.run(async (tx) => {
      const ok = await this.repo.transition(id, ['WAITING'], { status: 'ORIENTED', destination: input.destination, orientedAt: now, orientedBy: actor.userId, ...(input.note ? { note: input.note } : {}) }, tx);
      if (!ok) throw new ConflictError('Cette admission n\'est plus en attente', 'admission_not_waiting');
      await this.events.publish(
        { type: EventTypes.PATIENT_ORIENTED, data: { admissionId: id, patientId: a.patientId, destination: input.destination, priority: a.priority, urgent: a.priority !== 'NORMAL' }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId },
        tx,
      );
    });
    return { ...a, status: 'ORIENTED', destination: input.destination, orientedAt: now, orientedBy: actor.userId, documentsProvided: provided };
  }

  async complete(id: string, actor: AdmissionActor): Promise<AdmissionRecord> {
    const a = await this.load(id, actor);
    const now = this.clock();
    if (!(await this.repo.transition(id, ['ORIENTED'], { status: 'COMPLETED', closedAt: now }))) {
      throw new ConflictError('Seule une admission orientée peut être clôturée', 'admission_not_oriented');
    }
    return { ...a, status: 'COMPLETED', closedAt: now };
  }

  async cancel(id: string, reason: string, actor: AdmissionActor): Promise<AdmissionRecord> {
    const a = await this.load(id, actor);
    const now = this.clock();
    await this.uow.run(async (tx) => {
      if (!(await this.repo.transition(id, ['WAITING', 'ORIENTED'], { status: 'CANCELLED', closedAt: now, cancelReason: reason }, tx))) {
        throw new ConflictError('Cette admission est déjà clôturée', 'admission_closed');
      }
      await this.events.publish(
        { type: EventTypes.ADMISSION_CANCELLED, data: { admissionId: id, patientId: a.patientId, reason }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId },
        tx,
      );
    });
    return { ...a, status: 'CANCELLED', closedAt: now, cancelReason: reason };
  }

  /** File d'attente : priorité (vital, urgent, normal) puis ordre d'arrivée ; temps d'attente et pièces manquantes. */
  async queue(destination: string | undefined, limit: number, actor: AdmissionActor): Promise<QueueEntry[]> {
    const rows = await this.repo.queue(actor.etablissementId, destination, limit);
    const required = await this.settings.get<string[]>('admission.required_documents', { etablissementId: actor.etablissementId });
    const now = this.clock().getTime();
    return rows
      .sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.arrivedAt.getTime() - b.arrivedAt.getTime())
      .map((a) => ({ ...a, waitingMinutes: Math.max(0, Math.floor((now - a.arrivedAt.getTime()) / MIN)), missingDocuments: required.filter((d) => !a.documentsProvided.includes(d)) }));
  }

  list(filter: { patientId?: string; status?: AdmissionStatus }, limit: number, offset: number, actor: AdmissionActor) {
    return this.repo.list(actor.etablissementId, filter, limit, offset);
  }

  /** Abonné à `patient.merged` : l'historique d'admission suit le dossier cible (idempotent). */
  async onPatientMerged(event: DomainEvent): Promise<void> {
    const { sourceId, targetId } = event.data as { sourceId: string; targetId: string };
    await this.repo.reassignPatient(sourceId, targetId);
  }
}
