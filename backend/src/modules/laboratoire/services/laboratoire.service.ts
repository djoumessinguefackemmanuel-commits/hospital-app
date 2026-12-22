import { BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } from '../../../core/errors/app-error';
import { EventTypes, type DomainEvent, type EncounterLookup, type EventPublisher, type PatientDemographics, type PatientDirectory, type SettingsReader, type UnitOfWork } from '../../../shared/contracts';
import type { CorrectDto, CreateAnalyteDto, CreateOrderDto, InstrumentDto, RangeDto, ResultsDto } from '../dtos/laboratoire.dto';
import type { AnalyteRecord, LabActor, OrderFilter, OrderItemRecord, OrderRecord, RangeSex } from '../models/laboratoire.model';
import type { LaboratoireRepository } from '../repositories/laboratoire.repository';
import { renderReport } from './report';
import { ageInDays, computeFlag, isCritical, pickRange, type CriticalLimits } from './flags';

const DRAFT_PERMISSIONS = ['LABO_RESULT_ENTER', 'LABO_RESULT_VALIDATE'];

const isUniqueViolation = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';

export class LaboratoireService {
  constructor(
    private readonly repo: LaboratoireRepository,
    private readonly uow: UnitOfWork,
    private readonly events: EventPublisher,
    private readonly patients: PatientDirectory,
    private readonly demographics: PatientDemographics,
    private readonly encounters: EncounterLookup,
    private readonly settings: SettingsReader,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ── Catalogue ──────────────────────────────────────────────────────────────

  async createAnalyte(input: CreateAnalyteDto, actor: LabActor): Promise<AnalyteRecord> {
    if ((await this.repo.findAnalytes(actor.etablissementId, [input.code])).length) throw new ConflictError('Ce code d\'analyse existe déjà', 'analyte_exists');
    try {
      return await this.repo.createAnalyte({ etablissementId: actor.etablissementId, code: input.code, name: input.name, unit: input.unit, ranges: input.ranges });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError('Ce code d\'analyse existe déjà', 'analyte_exists');
      throw e;
    }
  }
  async addRange(id: string, range: RangeDto, actor: LabActor): Promise<AnalyteRecord> {
    await this.loadAnalyte(id, actor);
    await this.repo.addRange(id, range);
    return this.loadAnalyte(id, actor);
  }
  async setAnalyteActive(id: string, active: boolean, actor: LabActor): Promise<AnalyteRecord> {
    await this.loadAnalyte(id, actor);
    await this.repo.setAnalyteActive(id, actor.etablissementId, active);
    return this.loadAnalyte(id, actor);
  }
  listAnalytes(includeInactive: boolean, actor: LabActor) {
    return this.repo.listAnalytes(actor.etablissementId, includeInactive);
  }
  private async loadAnalyte(id: string, actor: LabActor): Promise<AnalyteRecord> {
    const a = await this.repo.findAnalyte(id);
    if (!a || a.etablissementId !== actor.etablissementId) throw new NotFoundError('Analyse introuvable', 'analyte_not_found');
    return a;
  }

  // ── Demandes ───────────────────────────────────────────────────────────────

  private async load(id: string, actor: LabActor): Promise<OrderRecord> {
    const o = await this.repo.findOrder(id);
    if (!o || o.etablissementId !== actor.etablissementId) throw new NotFoundError('Demande introuvable', 'order_not_found');
    if (!(await this.patients.isAccessible(o.patientId, actor))) throw new NotFoundError('Demande introuvable', 'order_not_found');
    return o;
  }

  async createOrder(input: CreateOrderDto, actor: LabActor): Promise<OrderRecord> {
    if (!(await this.patients.isAccessible(input.patientId, actor))) throw new NotFoundError('Dossier introuvable', 'patient_not_found');
    if (input.source && !(await this.encounters.belongsTo(input.source.type, input.source.id, input.patientId, actor.etablissementId))) {
      throw new BusinessRuleError('Ce contexte de soins n\'existe pas pour ce patient', 'encounter_mismatch');
    }
    const found = await this.repo.findAnalytes(actor.etablissementId, input.analytes);
    const missing = input.analytes.filter((c) => !found.some((a) => a.code === c && a.active));
    if (missing.length) throw new BusinessRuleError(`Analyse inconnue ou désactivée : ${missing.join(', ')}`, 'analyte_unknown');
    const now = this.clock();
    return this.uow.run(async (tx) => {
      const year = now.getUTCFullYear();
      const seq = await this.repo.nextSequence(actor.etablissementId, year, tx);
      return this.repo.createOrder(
        { etablissementId: actor.etablissementId, reference: `LAB-${year}-${String(seq).padStart(6, '0')}`, patientId: input.patientId, orderedBy: actor.userId, priority: input.priority, clinicalNote: input.clinicalNote, sourceType: input.source?.type, sourceId: input.source?.id, analytes: found },
        tx,
      );
    });
  }

  async collect(id: string, actor: LabActor): Promise<OrderRecord> {
    const o = await this.load(id, actor);
    await this.uow.run(async (tx) => {
      const r = await this.repo.collect(id, { by: actor.userId, at: this.clock() }, tx);
      if (!r) throw new ConflictError('Cette demande ne peut pas être prélevée dans son état actuel', 'order_not_collectable');
      await this.events.publish({ type: EventTypes.LAB_SAMPLE_COLLECTED, data: { orderId: id, reference: o.reference, patientId: o.patientId, barcode: r.barcode }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId }, tx);
    });
    return this.load(id, actor);
  }

  async receive(id: string, actor: LabActor): Promise<OrderRecord> {
    await this.load(id, actor);
    if (!(await this.repo.receive(id, { by: actor.userId, at: this.clock() }))) throw new ConflictError('Seul un échantillon prélevé peut être réceptionné', 'order_not_receivable');
    return this.load(id, actor);
  }

  async reject(id: string, reason: string, actor: LabActor): Promise<OrderRecord> {
    await this.load(id, actor);
    if (!(await this.repo.reject(id, { by: actor.userId, at: this.clock(), reason }))) throw new ConflictError('Seul un échantillon prélevé ou reçu peut être rejeté', 'order_not_rejectable');
    return this.load(id, actor);
  }

  /** Limites critiques du paramètre `lab.critical_values` : { "K": { "low": 2.5, "high": 6.5 } }. */
  private async criticalLimits(etablissementId: string): Promise<Record<string, CriticalLimits>> {
    return (await this.settings.get<Record<string, CriticalLimits> | null>('lab.critical_values', { etablissementId })) ?? {};
  }

  /**
   * Saisie (ou correction avant validation) des résultats par le technicien. Chaque valeur est interprétée selon l'âge et le sexe ;
   * une valeur critique alerte le prescripteur tout de suite, sans attendre la validation du biologiste.
   */
  async enterResults(id: string, input: ResultsDto, actor: LabActor): Promise<OrderRecord> {
    const o = await this.load(id, actor);
    if (!['RECEIVED', 'IN_ANALYSIS', 'RESULTED'].includes(o.status)) throw new ConflictError('Les résultats se saisissent sur un échantillon reçu, avant validation', 'order_not_analysable');
    const items = o.items ?? [];
    const byCode = new Map(items.map((i) => [i.analyteCode, i]));
    const unknown = input.results.filter((r) => !byCode.has(r.analyte)).map((r) => r.analyte);
    if (unknown.length) throw new BusinessRuleError(`Analyse absente de la demande : ${unknown.join(', ')}`, 'analyte_not_in_order');

    const now = this.clock();
    const demo = await this.demographics.get(o.patientId, actor.etablissementId);
    const sex: RangeSex | null = demo?.sex === 'M' || demo?.sex === 'F' ? demo.sex : null;
    const age = demo ? ageInDays(demo.birthDate, now) : 0;
    const critical = await this.criticalLimits(actor.etablissementId);
    const analytes = new Map((await this.repo.findAnalytes(actor.etablissementId, input.results.map((r) => r.analyte))).map((a) => [a.code, a]));

    const rows = input.results.map((r) => {
      const item = byCode.get(r.analyte)!;
      const range = demo ? pickRange(analytes.get(r.analyte)?.ranges ?? [], sex, age) : undefined;
      return { itemId: item.id, code: r.analyte, value: r.value, flag: computeFlag(r.value, range, critical[r.analyte]), comment: r.comment, by: actor.userId, at: now };
    });
    const merged: OrderItemRecord[] = items.map((i) => {
      const row = rows.find((r) => r.itemId === i.id);
      return row ? { ...i, value: row.value, flag: row.flag } : i;
    });
    const complete = merged.every((i) => i.value !== null);
    const autoValidate = complete && merged.every((i) => i.flag === 'NORMAL') && (await this.settings.get<boolean>('lab.autovalidation.enabled', { etablissementId: actor.etablissementId }));

    await this.uow.run(async (tx) => {
      await this.repo.saveResults(id, rows, tx);
      if (!(await this.repo.setAnalysisStatus(id, complete ? 'RESULTED' : 'IN_ANALYSIS', tx))) {
        throw new ConflictError('La demande a changé pendant la saisie (déjà validée ?)', 'order_not_analysable');
      }
      const base = { actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId };
      if (rows.some((r) => isCritical(r.flag)) && (await this.repo.markCriticalAlerted(id, now, tx))) {
        await this.events.publish({ type: EventTypes.ALERT_CRITICAL, data: { orderId: id, reference: o.reference, patientId: o.patientId, orderedBy: o.orderedBy }, ...base }, tx);
      }
      if (autoValidate) {
        if (!(await this.repo.validate(id, { by: null, at: now, auto: true }, tx))) throw new ConflictError('La demande a changé pendant la saisie', 'order_not_analysable');
        await this.events.publish({ type: EventTypes.LAB_RESULT_READY, data: { orderId: id, reference: o.reference, patientId: o.patientId, orderedBy: o.orderedBy, auto: true }, ...base }, tx);
      }
    });
    return this.load(id, actor);
  }

  /** Validation biologique. Séparation des tâches : qui a saisi un résultat de la demande ne la valide pas (règle `security.sod.rules`). */
  async validate(id: string, actor: LabActor): Promise<OrderRecord> {
    const o = await this.load(id, actor);
    if (o.status !== 'RESULTED') throw new ConflictError('Seule une demande dont tous les résultats sont saisis peut être validée', 'order_not_validable');
    await this.assertSegregation(o, actor);
    await this.uow.run(async (tx) => {
      if (!(await this.repo.validate(id, { by: actor.userId, at: this.clock(), auto: false }, tx))) throw new ConflictError('Cette demande a déjà été validée ou modifiée', 'order_not_validable');
      await this.events.publish({ type: EventTypes.LAB_RESULT_READY, data: { orderId: id, reference: o.reference, patientId: o.patientId, orderedBy: o.orderedBy, auto: false }, actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId }, tx);
    });
    return this.load(id, actor);
  }

  /** Annulation d'une demande avant toute saisie de résultat. */
  async cancel(id: string, reason: string, actor: LabActor): Promise<OrderRecord> {
    await this.load(id, actor);
    if (!(await this.repo.cancel(id, { by: actor.userId, at: this.clock(), reason }))) throw new ConflictError('Cette demande ne peut plus être annulée (analyse commencée, validée ou déjà annulée)', 'order_not_cancellable');
    return this.load(id, actor);
  }

  /**
   * Correction d'un résultat déjà validé : la valeur d'origine reste dans l'historique, le prescripteur est prévenu,
   * une valeur devenue critique rouvre l'alerte. Séparation des tâches : pas par la personne qui a saisi un résultat de la demande.
   */
  async correct(id: string, input: CorrectDto, actor: LabActor): Promise<OrderRecord> {
    const o = await this.load(id, actor);
    if (o.status !== 'VALIDATED') throw new ConflictError('Seul un résultat validé se corrige ici ; avant validation, ressaisissez-le', 'order_not_corrigible');
    const item = (o.items ?? []).find((i) => i.analyteCode === input.analyte);
    if (!item) throw new BusinessRuleError(`Analyse absente de la demande : ${input.analyte}`, 'analyte_not_in_order');
    await this.assertSegregation(o, actor);
    const now = this.clock();
    const demo = await this.demographics.get(o.patientId, actor.etablissementId);
    const sex: RangeSex | null = demo?.sex === 'M' || demo?.sex === 'F' ? demo.sex : null;
    const analyte = (await this.repo.findAnalytes(actor.etablissementId, [input.analyte]))[0];
    const range = demo ? pickRange(analyte?.ranges ?? [], sex, ageInDays(demo.birthDate, now)) : undefined;
    const flag = computeFlag(input.value, range, (await this.criticalLimits(actor.etablissementId))[input.analyte]);
    const base = { actorId: actor.userId, etablissementId: actor.etablissementId, correlationId: actor.correlationId };
    await this.uow.run(async (tx) => {
      const c = await this.repo.applyCorrection(id, item, { value: input.value, flag, reason: input.reason, by: actor.userId, at: now }, tx);
      if (!c) throw new ConflictError('La demande a changé pendant la correction', 'order_not_corrigible');
      await this.events.publish({ type: EventTypes.LAB_RESULT_CORRECTED, data: { orderId: id, reference: o.reference, patientId: o.patientId, orderedBy: o.orderedBy, correctionId: c.id }, ...base }, tx);
      if (isCritical(flag) && !isCritical(item.flag)) {
        await this.repo.rearmCritical(id, now, tx);
        await this.events.publish({ type: EventTypes.ALERT_CRITICAL, data: { orderId: id, reference: o.reference, patientId: o.patientId, orderedBy: o.orderedBy, correctionId: c.id }, ...base }, tx);
      }
    });
    return this.load(id, actor);
  }

  private async assertSegregation(o: OrderRecord, actor: LabActor): Promise<void> {
    const rules = await this.settings.get<Record<string, string[]> | null>('security.sod.rules', { etablissementId: actor.etablissementId });
    const lab = rules?.['laboratoire'] ?? [];
    if (lab.includes('ENTER_RESULT') && lab.includes('VALIDATE_RESULT') && (o.items ?? []).some((i) => i.enteredBy === actor.userId)) {
      throw new ForbiddenError('Vous ne pouvez pas valider ou corriger des résultats que vous avez saisis', 'sod_violation');
    }
  }

  /**
   * Import des résultats d'un automate : lignes (code-barres de l'échantillon, analyse, valeur). Chaque demande est traitée comme une saisie
   * normale (interprétation, alerte critique, validation automatique éventuelle) ; une ligne en erreur n'empêche pas les autres.
   */
  async importInstrument(input: InstrumentDto, actor: LabActor): Promise<{ barcode: string; status: 'OK' | 'ERROR'; code?: string }[]> {
    const groups = new Map<string, InstrumentDto['lines']>();
    for (const l of input.lines) groups.set(l.barcode, [...(groups.get(l.barcode) ?? []), l]);
    const out: { barcode: string; status: 'OK' | 'ERROR'; code?: string }[] = [];
    for (const [barcode, lines] of groups) {
      try {
        const o = await this.repo.findByBarcode(actor.etablissementId, barcode);
        if (!o) throw new NotFoundError('Échantillon inconnu', 'sample_not_found');
        const unique = [...new Map(lines.map((l) => [l.analyte, l])).values()];
        await this.enterResults(o.id, { results: unique.map((l) => ({ analyte: l.analyte, value: l.value, comment: l.comment })) }, actor);
        out.push({ barcode, status: 'OK' });
      } catch (e) {
        out.push({ barcode, status: 'ERROR', code: (e as { code?: string }).code ?? 'internal_error' });
      }
    }
    return out;
  }

  // ── Valeurs critiques : accusé de réception et remontée ───────────────────

  /** Alertes critiques sans accusé : celles du prescripteur, ou toutes pour le laboratoire (droit LABO_CRITICAL_ACK). */
  async criticalPending(actor: LabActor): Promise<OrderRecord[]> {
    const lab = actor.permissions.includes('LABO_CRITICAL_ACK');
    const rows = await this.repo.listCriticalPending(actor.etablissementId, lab ? undefined : actor.userId, 200);
    const visible: OrderRecord[] = [];
    for (const o of rows) if (await this.patients.isAccessible(o.patientId, actor)) visible.push(this.redact(o, actor));
    return visible;
  }

  /** Accusé de réception de la valeur critique : le prescripteur, ou le laboratoire une fois le prescripteur joint. */
  async acknowledgeCritical(id: string, actor: LabActor): Promise<OrderRecord> {
    const o = await this.load(id, actor);
    if (o.orderedBy !== actor.userId && !actor.permissions.includes('LABO_CRITICAL_ACK')) throw new ForbiddenError('Seul le prescripteur ou le laboratoire accuse réception', 'not_allowed_to_acknowledge');
    if (!(await this.repo.acknowledgeCritical(id, actor.userId, this.clock()))) throw new ConflictError('Aucune alerte critique en attente sur cette demande', 'critical_not_pending');
    return this.load(id, actor);
  }

  /** Remonte au laboratoire les alertes critiques restées sans accusé au-delà de `lab.critical_ack_max_min` (une fois par demande). */
  async checkCriticalAcks(): Promise<number> {
    const now = this.clock();
    const limits = new Map<string, number>();
    let emitted = 0;
    for (const o of await this.repo.listCriticalOverdue(new Date(now.getTime() - 60_000), 200)) {
      let max = limits.get(o.etablissementId);
      if (max === undefined) {
        max = await this.settings.get<number>('lab.critical_ack_max_min', { etablissementId: o.etablissementId });
        limits.set(o.etablissementId, max);
      }
      const waited = Math.floor((now.getTime() - o.criticalAlertedAt!.getTime()) / 60_000);
      if (waited < max) continue;
      await this.uow.run(async (tx) => {
        if (!(await this.repo.markCriticalEscalated(o.id, now, tx))) return;
        await this.events.publish({ type: EventTypes.ALERT_CRITICAL_UNACKNOWLEDGED, data: { orderId: o.id, reference: o.reference, orderedBy: o.orderedBy, waitingMinutes: waited }, etablissementId: o.etablissementId }, tx);
        emitted++;
      });
    }
    return emitted;
  }

  /** Compte rendu PDF d'une demande validée (nom du patient, résultats, corrections éventuelles). */
  async report(id: string, actor: LabActor): Promise<{ filename: string; pdf: Buffer }> {
    const o = await this.load(id, actor);
    if (o.status !== 'VALIDATED') throw new ConflictError('Le compte rendu n\'existe qu\'une fois la demande validée', 'order_not_validated');
    const patient = await this.demographics.get(o.patientId, actor.etablissementId);
    if (!patient) throw new NotFoundError('Dossier introuvable', 'patient_not_found');
    return { filename: `${o.reference}.pdf`, pdf: await renderReport(o, patient, this.clock()) };
  }

  /** Lecture : tant que la demande n'est pas validée, les valeurs ne sont visibles que du laboratoire. */
  async get(id: string, actor: LabActor): Promise<OrderRecord> {
    return this.redact(await this.load(id, actor), actor);
  }
  async list(filter: OrderFilter, limit: number, offset: number, actor: LabActor): Promise<OrderRecord[]> {
    const rows = await this.repo.listOrders(actor.etablissementId, filter, limit, offset);
    const visible: OrderRecord[] = [];
    for (const o of rows) if (await this.patients.isAccessible(o.patientId, actor)) visible.push(o);
    return visible;
  }
  private redact(o: OrderRecord, actor: LabActor): OrderRecord {
    if (o.status === 'VALIDATED' || actor.permissions.some((p) => DRAFT_PERMISSIONS.includes(p))) return o;
    return { ...o, items: (o.items ?? []).map((i) => ({ ...i, value: null, flag: null, comment: null, enteredBy: null, enteredAt: null })) };
  }

  /** Dossiers fusionnés : les demandes suivent le dossier conservé. */
  async onPatientMerged(event: DomainEvent): Promise<void> {
    const d = event.data as { sourceId?: string; targetId?: string };
    if (d.sourceId && d.targetId) await this.repo.reassignPatient(d.sourceId, d.targetId);
  }
}
