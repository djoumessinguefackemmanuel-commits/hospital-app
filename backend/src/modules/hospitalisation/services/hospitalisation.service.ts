import { BusinessRuleError, ConflictError, NotFoundError } from '../../../core/errors/app-error';
import { EventTypes, type DomainEvent, type EventPublisher, type SettingsReader, type UnitOfWork } from '../../../shared/contracts';
import type { CreateBedDto, CreateRoomDto, CreateWardDto, DischargeDto, TransferDto } from '../dtos/hospitalisation.dto';
import type { BedFilter, BedRecord, BedStatus, HospiActor, PendingStay, StayFilter, StayRecord } from '../models/hospitalisation.model';
import type { HospitalisationRepository } from '../repositories/hospitalisation.repository';

const RANK: Record<string, number> = { VITAL: 0, URGENT: 1, NORMAL: 2 };
const MIN = 60_000;
/** Changements de statut qu'un agent peut demander ; OCCUPIED n'est jamais posé à la main. */
const MANUAL: Record<string, BedStatus[]> = { AVAILABLE: ['CLEANING', 'OUT_OF_SERVICE'], CLEANING: ['AVAILABLE', 'OUT_OF_SERVICE'], OUT_OF_SERVICE: ['AVAILABLE', 'CLEANING'] };

export class HospitalisationService {
  constructor(
    private readonly repo: HospitalisationRepository,
    private readonly uow: UnitOfWork,
    private readonly events: EventPublisher,
    private readonly settings: SettingsReader,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ── Structure ───────────────────────────────────────────────────────────────

  createWard(input: CreateWardDto, actor: HospiActor) {
    return this.repo.createWard(actor.etablissementId, input.code, input.name);
  }

  listWards(actor: HospiActor) {
    return this.repo.listWards(actor.etablissementId);
  }

  async createRoom(input: CreateRoomDto, actor: HospiActor) {
    const ward = await this.repo.findWard(input.wardId);
    if (!ward || ward.etablissementId !== actor.etablissementId) throw new NotFoundError('Pavillon introuvable', 'ward_not_found');
    return this.repo.createRoom(actor.etablissementId, ward.id, input.code);
  }

  async createBed(input: CreateBedDto, actor: HospiActor) {
    const room = await this.repo.findRoom(input.roomId);
    if (!room || room.etablissementId !== actor.etablissementId) throw new NotFoundError('Chambre introuvable', 'room_not_found');
    return this.repo.createBed(actor.etablissementId, room.wardId, room.id, input.code);
  }

  listBeds(filter: BedFilter, limit: number, offset: number, actor: HospiActor) {
    return this.repo.listBeds(actor.etablissementId, filter, limit, offset);
  }

  occupancy(actor: HospiActor) {
    return this.repo.occupancy(actor.etablissementId);
  }

  /** Mise en nettoyage, hors service ou remise à disposition d'un lit (jamais un lit occupé). */
  async setBedStatus(id: string, status: BedStatus, actor: HospiActor): Promise<BedRecord> {
    const bed = await this.loadBed(id, actor);
    const from = (Object.keys(MANUAL) as BedStatus[]).filter((f) => MANUAL[f]!.includes(status));
    if (bed.status === 'OCCUPIED') throw new ConflictError('Ce lit est occupé : transférer ou faire sortir le patient d\'abord', 'bed_occupied');
    if (!(await this.repo.transitionBed(id, from, status))) throw new ConflictError(`Changement de statut impossible depuis ${bed.status}`, 'bed_status_conflict');
    return { ...bed, status };
  }

  // ── Séjours ─────────────────────────────────────────────────────────────────

  /** Abonné à `patient.oriented` : une orientation vers l'hospitalisation ouvre un séjour en attente de lit (idempotent). */
  async onPatientOriented(event: DomainEvent): Promise<void> {
    const d = event.data as { admissionId: string; patientId: string; destination: string; priority?: string };
    if (d.destination !== 'HOSPITALISATION' || !event.etablissementId) return;
    const etablissementId = event.etablissementId;
    if (await this.repo.findStayByAdmission(d.admissionId)) return;
    const now = this.clock();
    await this.uow.run(async (tx) => {
      const year = now.getUTCFullYear();
      const seq = await this.repo.nextSequence(etablissementId, year, tx);
      await this.repo.createStay(
        { etablissementId, reference: `HOSP-${year}-${String(seq).padStart(6, '0')}`, patientId: d.patientId, admissionId: d.admissionId, priority: d.priority ?? 'NORMAL', requestedAt: now },
        tx,
      );
    });
  }

  private async loadStay(id: string, actor: HospiActor): Promise<StayRecord> {
    const s = await this.repo.findStay(id);
    if (!s || s.etablissementId !== actor.etablissementId) throw new NotFoundError('Séjour introuvable', 'stay_not_found');
    return s;
  }

  private async loadBed(id: string, actor: HospiActor): Promise<BedRecord> {
    const b = await this.repo.findBed(id);
    if (!b || b.etablissementId !== actor.etablissementId) throw new NotFoundError('Lit introuvable', 'bed_not_found');
    return b;
  }

  async getStay(id: string, actor: HospiActor) {
    return { ...(await this.loadStay(id, actor)), movements: await this.repo.listMovements(id) };
  }

  list(filter: StayFilter, limit: number, offset: number, actor: HospiActor) {
    return this.repo.listStays(actor.etablissementId, filter, limit, offset);
  }

  /** Patients en attente de lit : vital, urgent, normal, puis ancienneté. */
  async pending(limit: number, actor: HospiActor): Promise<PendingStay[]> {
    const now = this.clock().getTime();
    return (await this.repo.listPending(actor.etablissementId, limit))
      .sort((a, b) => (RANK[a.priority] ?? 9) - (RANK[b.priority] ?? 9) || a.requestedAt.getTime() - b.requestedAt.getTime())
      .map((s) => ({ ...s, waitingMinutes: Math.max(0, Math.floor((now - s.requestedAt.getTime()) / MIN)) }));
  }

  /** Affecte un lit disponible à un séjour en attente. Les deux transitions sont atomiques : un seul gagnant par lit. */
  async assign(stayId: string, bedId: string, actor: HospiActor): Promise<StayRecord> {
    const stay = await this.loadStay(stayId, actor);
    if (stay.status !== 'PENDING_BED') throw new ConflictError('Ce séjour a déjà un lit ou est clos', 'stay_not_pending');
    const bed = await this.loadBed(bedId, actor);
    const now = this.clock();
    await this.uow.run(async (tx) => {
      if (!(await this.repo.transitionBed(bed.id, ['AVAILABLE'], 'OCCUPIED', tx))) throw new ConflictError('Ce lit n\'est pas disponible', 'bed_unavailable');
      if (!(await this.repo.assignStay(stay.id, bed.id, now, tx))) throw new ConflictError('Ce séjour a déjà un lit ou est clos', 'stay_not_pending');
      await this.repo.addMovement({ etablissementId: actor.etablissementId, stayId: stay.id, patientId: stay.patientId, type: 'ASSIGN', toBedId: bed.id, occurredAt: now, byUserId: actor.userId }, tx);
      await this.events.publish(
        { type: EventTypes.STAY_BED_ASSIGNED, data: { stayId: stay.id, patientId: stay.patientId, bedId: bed.id, wardId: bed.wardId }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId },
        tx,
      );
    });
    return { ...stay, status: 'ADMITTED', bedId: bed.id, admittedAt: now };
  }

  /** Libère un lit selon la politique de l'établissement : nettoyage obligatoire ou remise à disposition directe. */
  private async releaseBed(bedId: string, etablissementId: string, tx: unknown): Promise<void> {
    const cleaning = await this.settings.get<boolean>('hospi.cleaning_required', { etablissementId });
    if (!(await this.repo.transitionBed(bedId, ['OCCUPIED'], cleaning ? 'CLEANING' : 'AVAILABLE', tx))) {
      throw new ConflictError('Incohérence : le lit n\'était pas marqué occupé', 'bed_state_inconsistent');
    }
  }

  async transfer(stayId: string, input: TransferDto, actor: HospiActor): Promise<StayRecord> {
    const stay = await this.loadStay(stayId, actor);
    if (stay.status !== 'ADMITTED' || !stay.bedId) throw new ConflictError('Seul un patient hospitalisé peut être transféré', 'stay_not_admitted');
    if (stay.bedId === input.bedId) throw new BusinessRuleError('Le patient occupe déjà ce lit', 'same_bed');
    const target = await this.loadBed(input.bedId, actor);
    const from = stay.bedId;
    const now = this.clock();
    await this.uow.run(async (tx) => {
      if (!(await this.repo.transitionBed(target.id, ['AVAILABLE'], 'OCCUPIED', tx))) throw new ConflictError('Ce lit n\'est pas disponible', 'bed_unavailable');
      if (!(await this.repo.moveStay(stay.id, from, target.id, tx))) throw new ConflictError('Le séjour a changé entre-temps', 'stay_changed');
      await this.releaseBed(from, actor.etablissementId, tx);
      await this.repo.addMovement({ etablissementId: actor.etablissementId, stayId: stay.id, patientId: stay.patientId, type: 'TRANSFER', fromBedId: from, toBedId: target.id, reason: input.reason, occurredAt: now, byUserId: actor.userId }, tx);
      await this.events.publish(
        { type: EventTypes.STAY_TRANSFERRED, data: { stayId: stay.id, patientId: stay.patientId, fromBedId: from, toBedId: target.id, wardId: target.wardId }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId },
        tx,
      );
    });
    return { ...stay, bedId: target.id };
  }

  async discharge(stayId: string, input: DischargeDto, actor: HospiActor): Promise<StayRecord> {
    const stay = await this.loadStay(stayId, actor);
    if (stay.status !== 'ADMITTED' || !stay.bedId) throw new ConflictError('Seul un patient hospitalisé peut sortir', 'stay_not_admitted');
    const reasons = await this.settings.get<string[]>('hospi.discharge_reasons', { etablissementId: actor.etablissementId });
    if (!reasons.includes(input.reason)) throw new BusinessRuleError(`Motif de sortie inconnu : ${input.reason}`, 'invalid_discharge_reason');
    const bedId = stay.bedId;
    const now = this.clock();
    await this.uow.run(async (tx) => {
      if (!(await this.repo.dischargeStay(stay.id, { reason: input.reason, note: input.note, by: actor.userId, at: now }, tx))) throw new ConflictError('Ce séjour est déjà clos', 'stay_not_admitted');
      await this.releaseBed(bedId, actor.etablissementId, tx);
      await this.repo.addMovement({ etablissementId: actor.etablissementId, stayId: stay.id, patientId: stay.patientId, type: 'RELEASE', fromBedId: bedId, reason: input.reason, occurredAt: now, byUserId: actor.userId }, tx);
      await this.events.publish(
        { type: EventTypes.STAY_DISCHARGED, data: { stayId: stay.id, patientId: stay.patientId, reason: input.reason, bedId }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId },
        tx,
      );
    });
    return { ...stay, status: 'DISCHARGED', dischargedAt: now, dischargeReason: input.reason, dischargeNote: input.note ?? null, dischargedBy: actor.userId };
  }

  /**
   * Abonné à `patient.merged` : l'historique d'hospitalisation suit le dossier cible. Un même patient n'ayant
   * qu'un séjour actif, on arbitre les doublons selon une règle fixe (idempotent, rejouable) :
   *  - un séjour hospitalisé l'emporte sur une demande de lit en attente (qui est annulée) ;
   *  - entre deux demandes en attente, la plus ancienne est conservée ;
   *  - deux séjours HOSPITALISÉS (patient dans deux lits : donnée contradictoire) ne sont pas tranchés
   *    automatiquement : l'historique clos est rattaché, les séjours actifs restent en l'état et
   *    `stay.merge_conflict` est publié pour décision humaine.
   */
  async onPatientMerged(event: DomainEvent): Promise<void> {
    const { sourceId, targetId } = event.data as { sourceId: string; targetId: string };
    const now = this.clock();
    await this.uow.run(async (tx) => {
      const [src, tgt] = await Promise.all([this.repo.listActiveByPatient(sourceId, tx), this.repo.listActiveByPatient(targetId, tx)]);
      const reason = 'Doublon après fusion de dossiers patient';
      const cancel = async (s: StayRecord) => {
        if (await this.repo.cancelPending(s.id, reason, now, tx)) {
          await this.events.publish({ type: EventTypes.STAY_CANCELLED, data: { stayId: s.id, patientId: s.patientId, reason }, etablissementId: s.etablissementId }, tx);
        }
      };
      const s = src[0];
      const t = tgt[0];
      if (s && t) {
        if (s.status === 'ADMITTED' && t.status === 'ADMITTED') {
          await this.repo.reassignPatient(sourceId, targetId, true, tx);
          await this.events.publish({ type: EventTypes.STAY_MERGE_CONFLICT, data: { sourceStayId: s.id, targetStayId: t.id, sourcePatientId: sourceId, targetPatientId: targetId }, etablissementId: s.etablissementId }, tx);
          return;
        }
        if (s.status === 'ADMITTED') await cancel(t);
        else if (t.status === 'ADMITTED') await cancel(s);
        else await cancel(s.requestedAt <= t.requestedAt ? t : s);
      }
      await this.repo.reassignPatient(sourceId, targetId, false, tx);
    });
  }
}
