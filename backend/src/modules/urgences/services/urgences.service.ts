import { BusinessRuleError, ConflictError, NotFoundError } from '../../../core/errors/app-error';
import { EventTypes, type DomainEvent, type EventPublisher, type PatientDirectory, type SettingsReader, type UnitOfWork } from '../../../shared/contracts';
import type { OrientDto, RegisterDto, TriageDto } from '../dtos/urgences.dto';
import type { BoardEntry, TriageRecord, UrgencesActor, VisitFilter, VisitRecord } from '../models/urgences.model';
import type { UrgencesRepository } from '../repositories/urgences.repository';

const MIN = 60_000;
/** Priorité transmise à l'hospitalisation selon le niveau de triage. */
const priorityOf = (level: number | null) => (level === 1 ? 'VITAL' : level === 2 ? 'URGENT' : 'NORMAL');

export class UrgencesService {
  constructor(
    private readonly repo: UrgencesRepository,
    private readonly uow: UnitOfWork,
    private readonly events: EventPublisher,
    private readonly patients: PatientDirectory,
    private readonly settings: SettingsReader,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async load(id: string, actor: UrgencesActor): Promise<VisitRecord> {
    const v = await this.repo.find(id);
    if (!v || v.etablissementId !== actor.etablissementId) throw new NotFoundError('Passage introuvable', 'visit_not_found');
    return v;
  }

  private async checkPatient(patientId: string, actor: UrgencesActor): Promise<void> {
    if (!(await this.patients.isAccessible(patientId, actor))) throw new NotFoundError('Dossier introuvable', 'patient_not_found');
  }

  /** Délais cibles porte-médecin par niveau (minutes) ; un niveau absent du paramètre retombe sur 120 min. */
  private async targets(etablissementId: string): Promise<Record<string, number>> {
    return this.settings.get<Record<string, number>>('triage.target_delay_min', { etablissementId });
  }
  private targetFor(targets: Record<string, number>, level: number): number {
    return targets[String(level)] ?? 120;
  }

  /**
   * Enregistre un passage. Une arrivée vitale passe directement en déchocage (niveau 1, triée d'office) :
   * l'identité peut rester provisoire et être régularisée ensuite.
   */
  async register(input: RegisterDto, actor: UrgencesActor): Promise<VisitRecord> {
    if (input.patientId) await this.checkPatient(input.patientId, actor);
    const now = this.clock();
    const visit = await this.uow.run(async (tx) => {
      const year = now.getUTCFullYear();
      const seq = await this.repo.nextSequence(actor.etablissementId, year, tx);
      const v = await this.repo.create(
        {
          etablissementId: actor.etablissementId, reference: `URG-${year}-${String(seq).padStart(6, '0')}`, patientId: input.patientId, provisionalIdentity: input.provisionalIdentity,
          complaint: input.complaint, vital: input.vital, arrivedAt: now, createdBy: actor.userId,
          ...(input.vital
            ? { status: 'TRIAGED' as const, triageLevel: 1, triagedAt: now, triagedBy: actor.userId, location: input.location ?? 'DECHOCAGE' }
            : { status: 'WAITING_TRIAGE' as const, ...(input.location ? { location: input.location } : {}) }),
        },
        tx,
      );
      if (input.vital) {
        await this.repo.addTriage({ etablissementId: actor.etablissementId, visitId: v.id, level: 1, complaint: input.complaint, vitals: {}, byUserId: actor.userId, at: now }, tx);
        await this.events.publish({ type: EventTypes.EMERGENCY_TRIAGED, data: { visitId: v.id, patientId: v.patientId, level: 1, vital: true }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId }, tx);
      }
      return v;
    });
    return visit;
  }

  /** Évaluation par l'IOA. Un nouveau triage est possible tant que le médecin n'a pas pris en charge (aggravation, amélioration). */
  async triage(id: string, input: TriageDto, actor: UrgencesActor): Promise<VisitRecord> {
    const v = await this.load(id, actor);
    if (v.status !== 'WAITING_TRIAGE' && v.status !== 'TRIAGED') throw new ConflictError('Ce passage ne peut plus être trié (prise en charge commencée ou clos)', 'visit_not_triageable');
    const now = this.clock();
    await this.uow.run(async (tx) => {
      if (!(await this.repo.applyTriage(id, { level: input.level, by: actor.userId, at: now, location: input.location }, tx))) {
        throw new ConflictError('Ce passage ne peut plus être trié', 'visit_not_triageable');
      }
      await this.repo.addTriage({ etablissementId: actor.etablissementId, visitId: id, level: input.level, complaint: input.complaint, vitals: input.vitals, byUserId: actor.userId, at: now }, tx);
      await this.events.publish(
        { type: EventTypes.EMERGENCY_TRIAGED, data: { visitId: id, patientId: v.patientId, level: input.level, vital: input.level === 1 }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId },
        tx,
      );
    });
    return { ...v, status: 'TRIAGED', triageLevel: input.level, triagedAt: v.triagedAt ?? now, triagedBy: v.triagedBy ?? actor.userId };
  }

  /** Prise en charge par le médecin (fin de l'attente porte-médecin). */
  async takeCharge(id: string, location: string | undefined, actor: UrgencesActor): Promise<VisitRecord> {
    const v = await this.load(id, actor);
    if (v.status !== 'TRIAGED') throw new ConflictError('Seul un patient trié peut être pris en charge', 'visit_not_triaged');
    const now = this.clock();
    if (!(await this.repo.startCare(id, { by: actor.userId, at: now, location }))) throw new ConflictError('Ce patient a déjà été pris en charge', 'visit_not_triaged');
    return { ...v, status: 'IN_CARE', careStartedAt: now, careBy: actor.userId, location: location ?? v.location };
  }

  /** Régularise l'identité d'un passage ouvert à identité provisoire. */
  async identify(id: string, patientId: string, actor: UrgencesActor): Promise<VisitRecord> {
    const v = await this.load(id, actor);
    if (v.patientId) throw new ConflictError('Ce passage est déjà rattaché à un dossier', 'visit_already_identified');
    await this.checkPatient(patientId, actor);
    if (!(await this.repo.identify(id, patientId))) throw new ConflictError('Ce passage est clos ou déjà identifié', 'visit_already_identified');
    return { ...v, patientId };
  }

  /**
   * Orientation de fin de passage : hospitalisation (demande de lit via `patient.oriented`), retour à domicile,
   * transfert, décès, départ sans soin. L'hospitalisation exige un patient identifié.
   */
  async orient(id: string, input: OrientDto, actor: UrgencesActor): Promise<VisitRecord> {
    const v = await this.load(id, actor);
    // Un patient parti avant la prise en charge peut être clos depuis l'attente ; toute autre issue suit la prise en charge.
    const from = input.outcome === 'LEFT_WITHOUT_CARE' ? (['WAITING_TRIAGE', 'TRIAGED', 'IN_CARE'] as const) : (['IN_CARE'] as const);
    if (!(from as readonly string[]).includes(v.status)) throw new ConflictError('Ce passage n\'est pas dans un état permettant cette orientation', 'visit_not_orientable');
    if (input.outcome === 'HOSPITALISATION' && !v.patientId) throw new BusinessRuleError('Identifier le patient avant de demander une hospitalisation', 'patient_unidentified');
    const now = this.clock();
    await this.uow.run(async (tx) => {
      if (!(await this.repo.close(id, [...from], { outcome: input.outcome, note: input.note, by: actor.userId, at: now }, tx))) {
        throw new ConflictError('Ce passage a changé entre-temps', 'visit_not_orientable');
      }
      const base = { actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId };
      if (input.outcome === 'HOSPITALISATION') {
        // `admissionId` désigne ici l'identifiant d'origine de la demande (le passage), clé d'idempotence côté hospitalisation.
        await this.events.publish({ type: EventTypes.PATIENT_ORIENTED, data: { admissionId: v.id, patientId: v.patientId, destination: 'HOSPITALISATION', priority: priorityOf(v.triageLevel), urgent: true, source: 'URGENCES' }, ...base }, tx);
      }
      await this.events.publish({ type: EventTypes.EMERGENCY_CLOSED, data: { visitId: v.id, patientId: v.patientId, outcome: input.outcome }, ...base }, tx);
    });
    return { ...v, status: 'CLOSED', outcome: input.outcome, outcomeNote: input.note ?? null, closedAt: now, closedBy: actor.userId };
  }

  async get(id: string, actor: UrgencesActor): Promise<VisitRecord & { triages: TriageRecord[] }> {
    return { ...(await this.load(id, actor)), triages: await this.repo.listTriages(id) };
  }

  list(filter: VisitFilter, limit: number, offset: number, actor: UrgencesActor) {
    return this.repo.list(actor.etablissementId, filter, limit, offset);
  }

  /**
   * Tableau de bord : passages ouverts, du plus grave au moins grave (attente de triage en tête, puis niveau, puis ancienneté).
   * Références uniquement, aucun nom ni motif. Le délai suivi est celui de l'étape en cours.
   */
  async board(actor: UrgencesActor): Promise<BoardEntry[]> {
    const [visits, targets, triageMax] = await Promise.all([
      this.repo.listActive(actor.etablissementId),
      this.targets(actor.etablissementId),
      this.settings.get<number>('urgences.triage_wait_max_min', { etablissementId: actor.etablissementId }),
    ]);
    const now = this.clock().getTime();
    const rows = visits.map<BoardEntry>((v) => {
      const since = v.status === 'WAITING_TRIAGE' ? v.arrivedAt : v.triagedAt ?? v.arrivedAt;
      const waitingMinutes = Math.max(0, Math.floor((now - since.getTime()) / MIN));
      const targetMin = v.status === 'WAITING_TRIAGE' ? triageMax : v.status === 'TRIAGED' ? this.targetFor(targets, v.triageLevel ?? 5) : null;
      const overdueByMin = targetMin === null ? 0 : Math.max(0, waitingMinutes - targetMin);
      return { id: v.id, reference: v.reference, status: v.status, triageLevel: v.triageLevel, vital: v.vital, location: v.location, waitingMinutes, targetMin, overdue: overdueByMin > 0, overdueByMin, identified: v.patientId !== null };
    });
    const rank = (e: BoardEntry) => (e.status === 'WAITING_TRIAGE' ? 0 : e.triageLevel ?? 9);
    return rows.sort((a, b) => rank(a) - rank(b) || b.waitingMinutes - a.waitingMinutes);
  }

  /**
   * Balayage périodique des délais : une alerte `emergency.delay_exceeded` par étape et par passage (attente de triage,
   * attente du médecin). Conditionnel donc sûr en multi-instances. Retourne le nombre d'alertes émises.
   */
  async checkDelays(): Promise<number> {
    const now = this.clock();
    let emitted = 0;
    const settingsCache = new Map<string, { targets: Record<string, number>; triageMax: number }>();
    const cfg = async (etablissementId: string) => {
      let c = settingsCache.get(etablissementId);
      if (!c) {
        c = { targets: await this.targets(etablissementId), triageMax: await this.settings.get<number>('urgences.triage_wait_max_min', { etablissementId }) };
        settingsCache.set(etablissementId, c);
      }
      return c;
    };
    const alert = async (v: VisitRecord, kind: 'TRIAGE' | 'CARE', waiting: number, target: number, mark: (tx: unknown) => Promise<boolean>) => {
      await this.uow.run(async (tx) => {
        if (!(await mark(tx))) return;
        emitted++;
        await this.events.publish({ type: EventTypes.EMERGENCY_DELAY_EXCEEDED, data: { visitId: v.id, reference: v.reference, kind, level: v.triageLevel, waitingMinutes: waiting, targetMin: target }, etablissementId: v.etablissementId }, tx);
      });
    };
    for (const v of await this.repo.listUntriagedOverdue(now, 500)) {
      const { triageMax } = await cfg(v.etablissementId);
      const waiting = Math.floor((now.getTime() - v.arrivedAt.getTime()) / MIN);
      if (waiting > triageMax) await alert(v, 'TRIAGE', waiting, triageMax, (tx) => this.repo.markTriageAlerted(v.id, now, tx));
    }
    for (const v of await this.repo.listAwaitingCare(500)) {
      const { targets } = await cfg(v.etablissementId);
      const target = this.targetFor(targets, v.triageLevel ?? 5);
      const waiting = Math.floor((now.getTime() - (v.triagedAt ?? v.arrivedAt).getTime()) / MIN);
      if (waiting > target) await alert(v, 'CARE', waiting, target, (tx) => this.repo.markCareAlerted(v.id, now, tx));
    }
    return emitted;
  }

  /** Abonné à `patient.merged` : l'historique des passages suit le dossier cible (idempotent). */
  async onPatientMerged(event: DomainEvent): Promise<void> {
    const { sourceId, targetId } = event.data as { sourceId: string; targetId: string };
    await this.repo.reassignPatient(sourceId, targetId);
  }
}

