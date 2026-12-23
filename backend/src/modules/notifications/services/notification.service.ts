import type { Logger } from '../../../core/logger/logger';
import { ConflictError, NotFoundError } from '../../../core/errors/app-error';
import type { ContactDirectory, DomainEvent, SettingsReader, StaffDirectory } from '../../../shared/contracts';
import type { Channel, NewNotification, NotifActor, NotificationFilter, NotificationRecord, NotificationSender } from '../models/notification.model';
import type { NotificationRepository } from '../repositories/notification.repository';
import { renderTemplate } from './templates';
import { quietHoursEnd } from './time';

const HOUR = 3_600_000;
const SUBJECT = 'APPOINTMENT';
const ADMISSION_SUBJECT = 'ADMISSION';
export const ALERT_PERMISSION = 'ADMISSION_ALERT_RECEIVE';
const EMERGENCY_SUBJECT = 'EMERGENCY_VISIT';
export const EMERGENCY_ALERT_PERMISSION = 'URGENCES_ALERT_RECEIVE';

interface RdvCreated { appointmentId: string; patientId: string; startsAt: string; reminderOffsetsH?: number[] }
interface RdvCancelled { appointmentId: string; patientId: string; startsAt?: string }

export class NotificationService {
  private readonly senders = new Map<Channel, NotificationSender>();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly repo: NotificationRepository,
    private readonly settings: SettingsReader,
    private readonly contacts: ContactDirectory,
    private readonly staff: StaffDirectory,
    senders: NotificationSender[],
    private readonly logger: Logger,
    private readonly clock: () => Date = () => new Date(),
  ) {
    for (const s of senders) this.senders.set(s.channel, s);
  }

  private async channels(etablissementId: string): Promise<Channel[]> {
    const enabled = await this.settings.get<string[]>('notif.channels.enabled', { etablissementId });
    return enabled.map((c) => c.toUpperCase()).filter((c): c is Channel => c === 'EMAIL' || c === 'SMS');
  }

  private build(event: DomainEvent, appointmentId: string, patientId: string, channel: Channel, key: string, template: string, at: Date, payload: Record<string, unknown>): NewNotification {
    return {
      etablissementId: event.etablissementId as string, patientId, channel, template, subjectType: SUBJECT, subjectId: appointmentId,
      payload, dedupeKey: `rdv:${appointmentId}:${key}:${channel}`, scheduledFor: at,
    };
  }

  /** `rdv.created` : confirmation immédiate + un rappel par délai paramétré (idempotent). */
  async onRdvCreated(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as RdvCreated;
    const now = this.clock();
    const start = new Date(d.startsAt);
    const items: NewNotification[] = [];
    for (const channel of await this.channels(event.etablissementId)) {
      items.push(this.build(event, d.appointmentId, d.patientId, channel, 'confirm', 'rdv.confirmation', now, { startsAt: d.startsAt }));
      for (const h of d.reminderOffsetsH ?? []) {
        const at = new Date(start.getTime() - h * HOUR);
        if (at > now) items.push(this.build(event, d.appointmentId, d.patientId, channel, `h${h}`, 'rdv.reminder', at, { startsAt: d.startsAt, offsetH: h }));
      }
    }
    await this.repo.createMany(items);
  }

  /** `rdv.cancelled` : annule les rappels en attente et prévient le patient. */
  async onRdvCancelled(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as RdvCancelled;
    const now = this.clock();
    await this.repo.cancelBySubject(SUBJECT, d.appointmentId, now);
    const channels = await this.channels(event.etablissementId);
    await this.repo.createMany(channels.map((c) => this.build(event, d.appointmentId, d.patientId, c, 'cancelled', 'rdv.cancelled', now, { startsAt: d.startsAt })));
  }

  /** `rdv.arrived` : le patient est là, les rappels encore en attente n'ont plus d'objet. */
  async onRdvArrived(event: DomainEvent): Promise<void> {
    const d = event.data as { appointmentId: string };
    await this.repo.cancelBySubject(SUBJECT, d.appointmentId, this.clock());
  }

  /** `patient.called` : prévient le patient (SMS/e-mail) ; jamais bloqué par le silence nocturne. */
  async onPatientCalled(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { admissionId: string; patientId: string; location: string; attempt: number };
    const now = this.clock();
    const channels = await this.channels(event.etablissementId);
    await this.repo.createMany(
      channels.map((channel) => ({
        etablissementId: event.etablissementId as string, patientId: d.patientId, channel, template: 'admission.called', subjectType: ADMISSION_SUBJECT, subjectId: d.admissionId,
        payload: { location: d.location, immediate: true }, dedupeKey: `adm:${d.admissionId}:called:${d.attempt}:${channel}`, scheduledFor: now,
      })),
    );
  }

  /**
   * Alerte interne : prévient les agents détenant `permission` par les canaux de leur profil (e-mail par défaut),
   * si le canal est actif dans l'établissement. Une fois par agent, canal et sujet (clé de déduplication).
   */
  private async alertStaff(etablissementId: string, permission: string, template: string, subjectType: string, subjectId: string, keyPrefix: string, payload: Record<string, unknown>): Promise<void> {
    const enabled = await this.channels(etablissementId);
    const now = this.clock();
    const items: NewNotification[] = [];
    for (const c of await this.staff.contactsWithPermission(permission, etablissementId)) {
      for (const channel of c.channels.filter((ch) => enabled.includes(ch))) {
        const recipient = channel === 'EMAIL' ? c.email : c.phone;
        if (!recipient) continue;
        items.push({
          etablissementId, recipient, channel, template, subjectType, subjectId, payload: { ...payload, immediate: true },
          dedupeKey: `${keyPrefix}:${channel}:${recipient}`, scheduledFor: now,
        });
      }
    }
    await this.repo.createMany(items);
  }

  /** `admission.wait_exceeded` : attente dépassée en salle d'attente de l'accueil. */
  async onWaitExceeded(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { admissionId: string; reference: string; priority: string; waitingMinutes: number; targetMin: number };
    await this.alertStaff(event.etablissementId, ALERT_PERMISSION, 'admission.wait_exceeded', ADMISSION_SUBJECT, d.admissionId, `adm:${d.admissionId}:overdue`, {
      reference: d.reference, priority: d.priority, waitingMinutes: d.waitingMinutes, targetMin: d.targetMin,
    });
  }

  /** `emergency.delay_exceeded` : attente de triage ou du médecin dépassée aux urgences. */
  async onEmergencyDelayExceeded(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { visitId: string; reference: string; kind: string; level: number | null; waitingMinutes: number; targetMin: number };
    await this.alertStaff(event.etablissementId, EMERGENCY_ALERT_PERMISSION, 'urgences.delay_exceeded', EMERGENCY_SUBJECT, d.visitId, `urg:${d.visitId}:${d.kind}`, {
      reference: d.reference, kind: d.kind, level: d.level, waitingMinutes: d.waitingMinutes, targetMin: d.targetMin,
    });
  }

  /** Prévient un agent précis (ex. le prescripteur), une fois par canal et sujet. */
  private async alertUser(etablissementId: string, userId: string, template: string, subjectType: string, subjectId: string, keyPrefix: string, payload: Record<string, unknown>, immediate: boolean): Promise<void> {
    const c = await this.staff.contactForUser(userId, etablissementId);
    if (!c) return;
    const enabled = await this.channels(etablissementId);
    const now = this.clock();
    const items: NewNotification[] = [];
    for (const channel of c.channels.filter((ch) => enabled.includes(ch))) {
      const recipient = channel === 'EMAIL' ? c.email : c.phone;
      if (!recipient) continue;
      items.push({ etablissementId, recipient, channel, template, subjectType, subjectId, payload: { ...payload, immediate }, dedupeKey: `${keyPrefix}:${channel}:${recipient}`, scheduledFor: now });
    }
    await this.repo.createMany(items);
  }

  /** `lab.result_ready` : résultats validés, le prescripteur est prévenu (aucune valeur dans le message). */
  async onLabResultReady(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { orderId: string; reference: string; orderedBy: string };
    await this.alertUser(event.etablissementId, d.orderedBy, 'labo.result_ready', 'LAB_ORDER', d.orderId, `lab:${d.orderId}:ready`, { reference: d.reference }, false);
  }

  /** `alert.critical` : valeur critique, le prescripteur est prévenu tout de suite, même la nuit. */
  async onCriticalAlert(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { orderId: string; reference: string; orderedBy: string; correctionId?: string };
    await this.alertUser(event.etablissementId, d.orderedBy, 'labo.critical', 'LAB_ORDER', d.orderId, `lab:${d.orderId}:critical${d.correctionId ? `:${d.correctionId}` : ''}`, { reference: d.reference }, true);
  }

  /** `lab.result.corrected` : un compte rendu déjà publié a été corrigé. */
  async onLabCorrected(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { orderId: string; reference: string; orderedBy: string; correctionId: string };
    await this.alertUser(event.etablissementId, d.orderedBy, 'labo.corrected', 'LAB_ORDER', d.orderId, `lab:${d.orderId}:corrected:${d.correctionId}`, { reference: d.reference }, false);
  }

  /** `alert.critical_unacknowledged` : le laboratoire est prévenu qu'une valeur critique n'a pas été prise en compte. */
  async onCriticalUnacknowledged(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { orderId: string; reference: string; waitingMinutes: number };
    await this.alertStaff(event.etablissementId, 'LABO_ALERT_RECEIVE', 'labo.critical_unack', 'LAB_ORDER', d.orderId, `lab:${d.orderId}:unack`, { reference: d.reference, waitingMinutes: d.waitingMinutes });
  }

  /** `prescription.created` : les pharmaciens sont prévenus (aucune donnée médicale, la référence seulement). */
  async onPrescriptionCreated(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { prescriptionId: string; reference: string };
    await this.alertStaff(event.etablissementId, 'PHARMACIE_PRESCRIPTION_VALIDATE', 'pharma.to_validate', 'PRESCRIPTION', d.prescriptionId, `rx:${d.prescriptionId}:created`, { reference: d.reference });
  }
  /** `prescription.rejected` : le prescripteur est prévenu. */
  async onPrescriptionRejected(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { prescriptionId: string; reference: string; prescriberId: string };
    await this.alertUser(event.etablissementId, d.prescriberId, 'pharma.rejected', 'PRESCRIPTION', d.prescriptionId, `rx:${d.prescriptionId}:rejected`, { reference: d.reference }, false);
  }
  /** `pharmacie.countersign_requested` : un second pharmacien doit contre-signer. */
  async onCountersignRequested(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { dispensationId: string; reference: string };
    await this.alertStaff(event.etablissementId, 'PHARMACIE_DISPENSATION_COUNTERSIGN', 'pharma.countersign', 'DISPENSATION', d.dispensationId, `disp:${d.dispensationId}:countersign`, { reference: d.reference });
  }
  /** `stock.low` : seuil franchi, une alerte par franchissement. */
  async onStockLow(event: DomainEvent): Promise<void> {
    if (!event.etablissementId) return;
    const d = event.data as { medicamentId: string; name: string; total: number; minStock: number };
    await this.alertStaff(event.etablissementId, 'PHARMACIE_ALERT_RECEIVE', 'pharma.stock_low', 'MEDICAMENT', d.medicamentId, `stock:${d.medicamentId}:low:${event.eventId}`, { name: d.name, total: d.total, minStock: d.minStock });
  }

  /** Envoie les notifications dues : silence nocturne, contact introuvable, réessais avec temporisation. */
  async dispatchDue(now = this.clock(), batch = 50): Promise<number> {
    const due = await this.repo.claimDue(batch, now);
    for (const n of due) {
      try {
        await this.deliver(n, now);
      } catch (err) {
        this.logger.error({ err, notificationId: n.id }, 'échec inattendu de notification');
        await this.repo.reschedule(n.id, new Date(now.getTime() + 5 * 60_000), 'erreur interne', false).catch(() => undefined);
      }
    }
    return due.length;
  }

  private async deliver(n: NotificationRecord, now: Date): Promise<void> {
    const scope = { etablissementId: n.etablissementId };
    const [tz, quiet, maxRetry] = await Promise.all([
      this.settings.get<string>('l10n.timezone', scope),
      this.settings.get<{ start: string; end: string }>('notif.quiet_hours', scope),
      this.settings.get<number>('notif.retry.max', scope),
    ]);
    const quietEnd = n.payload['immediate'] === true ? null : quietHoursEnd(now, quiet, tz);
    if (quietEnd) return this.repo.reschedule(n.id, quietEnd, undefined, true);

    let to: string | undefined;
    if (n.patientId) {
      const contact = await this.contacts.getContact(n.patientId, n.etablissementId);
      to = n.channel === 'EMAIL' ? contact?.email : contact?.phone;
    } else {
      to = n.recipient;
    }
    if (!to) return this.repo.markSkipped(n.id, 'aucun contact pour ce canal');
    const sender = this.senders.get(n.channel);
    if (!sender) return this.repo.markFailed(n.id, `aucun fournisseur pour le canal ${n.channel}`);

    try {
      await sender.send({ to, ...renderTemplate(n.template, n.channel, n.payload, tz) });
      await this.repo.markSent(n.id, now);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (n.attempts > maxRetry) return this.repo.markFailed(n.id, message);
      await this.repo.reschedule(n.id, new Date(now.getTime() + 5 * 60_000 * 2 ** (n.attempts - 1)), message, false);
    }
  }

  list(filter: NotificationFilter, limit: number, offset: number, actor: NotifActor) {
    return this.repo.list(actor.etablissementId, filter, limit, offset);
  }

  async retry(id: string, actor: NotifActor): Promise<void> {
    const n = await this.repo.findById(id);
    if (!n || n.etablissementId !== actor.etablissementId) throw new NotFoundError('Notification introuvable', 'notification_not_found');
    if (!(await this.repo.requeue(id, this.clock()))) throw new ConflictError('Seules les notifications en échec peuvent être relancées', 'notification_not_failed');
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.dispatchDue()
        .catch((err) => this.logger.error({ err }, 'erreur du dispatcher de notifications'))
        .finally(() => {
          this.running = false;
        });
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
