import { BusinessRuleError, ConflictError, ForbiddenError, NotFoundError } from '../../../core/errors/app-error';
import { EventTypes, type DomainEvent, type EncounterLookup, type EventPublisher, type PatientDirectory, type SettingsReader, type Tx, type UnitOfWork } from '../../../shared/contracts';
import type { CreateInteractionDto, CreateMedicamentDto, CreatePrescriptionDto, DispenseDto, ReceiptDto } from '../dtos/pharmacie.dto';
import type { DispensationRecord, InteractionLevel, MedicamentRecord, PharmaActor, PrescriptionRecord, PrescriptionStatus, StockLine } from '../models/pharmacie.model';
import type { PharmacieRepository } from '../repositories/pharmacie.repository';

const isUniqueViolation = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
const dayOf = (d: Date) => new Date(`${d.toISOString().slice(0, 10)}T00:00:00.000Z`);

/**
 * Circuit du médicament : prescrire → valider (pharmacien) → dispenser → (contre-signer un stupéfiant).
 * La séparation des tâches est appliquée ici, toujours : elle ne dépend pas du paramètre `security.sod.rules`.
 */
export class PharmacieService {
  constructor(
    private readonly repo: PharmacieRepository,
    private readonly uow: UnitOfWork,
    private readonly events: EventPublisher,
    private readonly patients: PatientDirectory,
    private readonly encounters: EncounterLookup,
    private readonly settings: SettingsReader,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private base = (a: PharmaActor) => ({ actorId: a.userId, etablissementId: a.etablissementId, correlationId: a.correlationId });

  // ── Catalogue et interactions ─────────────────────────────────────────────

  async createMedicament(input: CreateMedicamentDto, actor: PharmaActor): Promise<MedicamentRecord> {
    if ((await this.repo.findMedicamentsByCodes(actor.etablissementId, [input.code])).length) throw new ConflictError('Ce code de médicament existe déjà', 'medicament_exists');
    try {
      return await this.repo.createMedicament({ etablissementId: actor.etablissementId, ...input });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError('Ce code de médicament existe déjà', 'medicament_exists');
      throw e;
    }
  }
  listMedicaments(includeInactive: boolean, actor: PharmaActor) { return this.repo.listMedicaments(actor.etablissementId, includeInactive); }
  async setMedicamentActive(id: string, active: boolean, actor: PharmaActor): Promise<MedicamentRecord> {
    const m = await this.repo.findMedicament(id);
    if (!m || m.etablissementId !== actor.etablissementId) throw new NotFoundError('Médicament introuvable', 'medicament_not_found');
    await this.repo.setMedicamentActive(id, actor.etablissementId, active);
    return { ...m, active };
  }
  async createInteraction(input: CreateInteractionDto, actor: PharmaActor) {
    const meds = await this.repo.findMedicamentsByCodes(actor.etablissementId, [input.medicamentA, input.medicamentB]);
    if (meds.length !== 2) throw new BusinessRuleError('Médicament inconnu', 'medicament_not_found');
    return this.repo.createInteraction(meds[0]!.id, meds[1]!.id, input.level, input.note);
  }
  listInteractions(actor: PharmaActor) { return this.repo.listInteractions(actor.etablissementId); }

  // ── Stock ──────────────────────────────────────────────────────────────────

  async receiveStock(input: ReceiptDto, actor: PharmaActor) {
    const now = this.clock();
    const expiry = new Date(`${input.expiryDate}T00:00:00.000Z`);
    if (expiry <= dayOf(now)) throw new BusinessRuleError('Ce lot est déjà périmé', 'lot_expired');
    const [med] = await this.repo.findMedicamentsByCodes(actor.etablissementId, [input.medicament]);
    if (!med || !med.active) throw new BusinessRuleError('Médicament inconnu ou désactivé', 'medicament_not_found');
    return this.repo.receiveStock({ medicamentId: med.id, lotNumber: input.lotNumber, expiryDate: expiry, quantity: input.quantity, by: actor.userId });
  }
  /** Stock disponible (lots non périmés) par médicament. */
  async stock(actor: PharmaActor): Promise<StockLine[]> {
    const meds = await this.repo.listMedicaments(actor.etablissementId, false);
    const lots = await this.repo.listLots(meds.map((m) => m.id), dayOf(this.clock()));
    return meds.map((medicament) => {
      const own = lots.filter((l) => l.medicamentId === medicament.id);
      return { medicament, total: own.reduce((s, l) => s + l.quantity, 0), lots: own };
    });
  }
  async expiring(actor: PharmaActor) {
    const days = await this.settings.get<number>('pharmacy.expiry_alert_days', { etablissementId: actor.etablissementId });
    return this.repo.expiringLots(actor.etablissementId, new Date(dayOf(this.clock()).getTime() + days * 86_400_000));
  }

  // ── Ordonnances ────────────────────────────────────────────────────────────

  private async load(id: string, actor: PharmaActor): Promise<PrescriptionRecord> {
    const p = await this.repo.findPrescription(id);
    if (!p || p.etablissementId !== actor.etablissementId || !(await this.patients.isAccessible(p.patientId, actor))) throw new NotFoundError('Ordonnance introuvable', 'prescription_not_found');
    return p;
  }

  async prescribe(input: CreatePrescriptionDto, actor: PharmaActor): Promise<PrescriptionRecord> {
    if (!(await this.patients.isAccessible(input.patientId, actor))) throw new NotFoundError('Dossier introuvable', 'patient_not_found');
    if (input.source && !(await this.encounters.belongsTo(input.source.type, input.source.id, input.patientId, actor.etablissementId))) {
      throw new BusinessRuleError('Ce contexte de soins n\'existe pas pour ce patient', 'encounter_mismatch');
    }
    const found = await this.repo.findMedicamentsByCodes(actor.etablissementId, input.lines.map((l) => l.medicament));
    const missing = input.lines.map((l) => l.medicament).filter((c) => !found.some((m) => m.code === c && m.active));
    if (missing.length) throw new BusinessRuleError(`Médicament inconnu ou désactivé : ${missing.join(', ')}`, 'medicament_not_found');
    const year = this.clock().getUTCFullYear();
    const created = await this.uow.run(async (tx) => {
      const seq = await this.repo.nextSequence(actor.etablissementId, year, tx);
      const p = await this.repo.createPrescription({
        etablissementId: actor.etablissementId, reference: `RX-${year}-${String(seq).padStart(6, '0')}`, patientId: input.patientId, prescriberId: actor.userId, note: input.note,
        sourceType: input.source?.type, sourceId: input.source?.id,
        lines: input.lines.map((l) => ({ medicament: found.find((m) => m.code === l.medicament)!, dosage: l.dosage, quantity: l.quantity, durationDays: l.durationDays, instructions: l.instructions })),
      }, tx);
      await this.events.publish({ type: EventTypes.PRESCRIPTION_CREATED, data: { prescriptionId: p.id, reference: p.reference, patientId: p.patientId, prescriberId: actor.userId }, ...this.base(actor) }, tx);
      return p;
    });
    return created;
  }

  /** Validation pharmaceutique : pas par le prescripteur ; une interaction bloquante interdit la validation (rejeter ou faire modifier). */
  async validate(id: string, actor: PharmaActor): Promise<PrescriptionRecord> {
    const p = await this.load(id, actor);
    if (p.prescriberId === actor.userId) throw new ForbiddenError('Vous ne pouvez pas valider votre propre prescription', 'sod_violation');
    if (p.status !== 'PRESCRIBED') throw new ConflictError('Seule une ordonnance en attente peut être validée', 'prescription_not_validable');
    const ids = (p.lines ?? []).map((l) => l.medicamentId);
    const others = await this.repo.openMedicamentIds(p.patientId, p.id);
    const found = await this.repo.findInteractions(ids, others.filter((o) => !ids.includes(o)));
    const blocking = await this.settings.get<InteractionLevel[]>('pharmacy.interaction.blocking_levels', { etablissementId: actor.etablissementId });
    const blocked = found.filter((i) => blocking.includes(i.level));
    if (blocked.length) {
      throw new BusinessRuleError(`Interaction bloquante : ${blocked.map((i) => `${i.a?.name} + ${i.b?.name}`).join(' ; ')}`, 'blocking_interaction');
    }
    const warnings = found.map((i) => ({ level: i.level, between: [i.a?.name ?? '', i.b?.name ?? ''] as [string, string], note: i.note }));
    await this.uow.run(async (tx) => {
      if (!(await this.repo.validate(id, { by: actor.userId, at: this.clock(), warnings }, tx))) throw new ConflictError('Cette ordonnance vient d\'être traitée', 'prescription_not_validable');
      await this.events.publish({ type: EventTypes.PRESCRIPTION_VALIDATED, data: { prescriptionId: id, reference: p.reference, patientId: p.patientId, prescriberId: p.prescriberId }, ...this.base(actor) }, tx);
    });
    return this.load(id, actor);
  }

  async reject(id: string, reason: string, actor: PharmaActor): Promise<PrescriptionRecord> {
    const p = await this.load(id, actor);
    if (p.prescriberId === actor.userId) throw new ForbiddenError('Vous ne pouvez pas traiter votre propre prescription', 'sod_violation');
    await this.uow.run(async (tx) => {
      if (!(await this.repo.reject(id, { by: actor.userId, at: this.clock(), reason }, tx))) throw new ConflictError('Seule une ordonnance en attente peut être refusée', 'prescription_not_rejectable');
      await this.events.publish({ type: EventTypes.PRESCRIPTION_REJECTED, data: { prescriptionId: id, reference: p.reference, patientId: p.patientId, prescriberId: p.prescriberId }, ...this.base(actor) }, tx);
    });
    return this.load(id, actor);
  }

  /** Annulation par le prescripteur (ou un droit d'annulation) tant que rien n'a été délivré. */
  async cancel(id: string, reason: string, actor: PharmaActor): Promise<PrescriptionRecord> {
    const p = await this.load(id, actor);
    if (p.prescriberId !== actor.userId && !actor.permissions.includes('PHARMACIE_PRESCRIPTION_CANCEL')) throw new ForbiddenError('Seul le prescripteur peut annuler cette ordonnance', 'not_prescriber');
    if (!(await this.repo.cancel(id, { by: actor.userId, at: this.clock(), reason }))) throw new ConflictError('Cette ordonnance ne peut plus être annulée (délivrance commencée ou déjà close)', 'prescription_not_cancellable');
    return this.load(id, actor);
  }

  get(id: string, actor: PharmaActor) { return this.load(id, actor); }
  async list(f: { status?: PrescriptionStatus; patientId?: string }, limit: number, offset: number, actor: PharmaActor) {
    const rows = await this.repo.listPrescriptions(actor.etablissementId, f, limit, offset);
    const out: PrescriptionRecord[] = [];
    for (const p of rows) if (await this.patients.isAccessible(p.patientId, actor)) out.push(p);
    return out;
  }

  // ── Dispensation ───────────────────────────────────────────────────────────

  /**
   * Dispensation, rejouable grâce à la clé d'idempotence. Un stupéfiant attend la contre-signature d'un second pharmacien
   * (`pharmacy.narcotics.double_check`) : aucune sortie de stock avant.
   */
  async dispense(prescriptionId: string, input: DispenseDto, actor: PharmaActor): Promise<DispensationRecord> {
    const existing = await this.repo.findDispensationByKey(actor.etablissementId, input.idempotencyKey);
    if (existing) {
      if (existing.prescriptionId !== prescriptionId) throw new ConflictError('Cette clé d\'idempotence est déjà utilisée', 'idempotency_key_reused');
      return existing;
    }
    const p = await this.load(prescriptionId, actor);
    if (!['VALIDATED', 'PARTIALLY_DISPENSED'].includes(p.status)) throw new ConflictError('Seule une ordonnance validée se dispense', 'prescription_not_dispensable');
    if (actor.userId === p.prescriberId || actor.userId === p.validatedBy) throw new ForbiddenError('Le prescripteur et le valideur ne dispensent pas la même ordonnance', 'sod_violation');
    const lines = p.lines ?? [];
    for (const r of input.lines) {
      const line = lines.find((l) => l.id === r.lineId);
      if (!line) throw new BusinessRuleError('Ligne absente de l\'ordonnance', 'line_not_in_prescription');
      if (r.quantity > line.quantityPrescribed - line.quantityDispensed) throw new BusinessRuleError(`Quantité supérieure au reste à délivrer pour ${line.medicamentName}`, 'quantity_exceeds_prescription');
    }
    const narcotic = input.lines.some((r) => lines.find((l) => l.id === r.lineId)!.narcotic);
    const doubleCheck = narcotic && (await this.settings.get<boolean>('pharmacy.narcotics.double_check', { etablissementId: actor.etablissementId }));
    try {
      const created = await this.uow.run(async (tx) => {
        const d = await this.repo.createDispensation({ etablissementId: actor.etablissementId, prescriptionId, idempotencyKey: input.idempotencyKey, status: doubleCheck ? 'AWAITING_COUNTERSIGN' : 'DONE', requested: input.lines, dispensedBy: actor.userId, doneAt: doubleCheck ? undefined : this.clock() }, tx);
        if (doubleCheck) {
          await this.events.publish({ type: EventTypes.PHARMACIE_COUNTERSIGN_REQUESTED, data: { dispensationId: d.id, prescriptionId, reference: p.reference }, ...this.base(actor) }, tx);
          return d;
        }
        await this.execute(d, p, actor, tx);
        return d;
      });
      return (await this.repo.findDispensation(created.id)) ?? created;
    } catch (e) {
      if (isUniqueViolation(e)) { // deux requêtes simultanées avec la même clé
        const again = await this.repo.findDispensationByKey(actor.etablissementId, input.idempotencyKey);
        if (again) return again;
      }
      throw e;
    }
  }

  /** Contre-signature d'une dispensation de stupéfiant : par un autre agent que celui qui l'a préparée. */
  async countersign(id: string, actor: PharmaActor): Promise<DispensationRecord> {
    const d = await this.repo.findDispensation(id);
    if (!d || d.etablissementId !== actor.etablissementId) throw new NotFoundError('Dispensation introuvable', 'dispensation_not_found');
    const p = await this.load(d.prescriptionId, actor);
    if (d.status !== 'AWAITING_COUNTERSIGN') throw new ConflictError('Cette dispensation n\'attend pas de contre-signature', 'not_awaiting_countersign');
    if (actor.userId === d.dispensedBy || actor.userId === p.prescriberId) throw new ForbiddenError('La contre-signature doit venir d\'une autre personne', 'sod_violation');
    if (!['VALIDATED', 'PARTIALLY_DISPENSED'].includes(p.status)) throw new ConflictError('L\'ordonnance n\'est plus dispensable', 'prescription_not_dispensable');
    await this.uow.run(async (tx) => {
      if (!(await this.repo.completeDispensation(id, actor.userId, this.clock(), tx))) throw new ConflictError('Cette dispensation vient d\'être contre-signée', 'not_awaiting_countersign');
      await this.execute(d, p, actor, tx);
    });
    return (await this.repo.findDispensation(id))!;
  }

  /** Sortie de stock (premier périmé, premier sorti), quantités délivrées, statut de l'ordonnance, événements. Tout ou rien. */
  private async execute(d: DispensationRecord, p: PrescriptionRecord, actor: PharmaActor, tx: Tx): Promise<void> {
    const today = dayOf(this.clock());
    const touched = new Map<string, number>();
    for (const r of d.requested) {
      const line = (p.lines ?? []).find((l) => l.id === r.lineId)!;
      const taken = await this.repo.takeStock(line.medicamentId, r.quantity, today, actor.userId, p.reference, tx);
      if (!taken) throw new ConflictError(`Stock insuffisant pour ${line.medicamentName}`, 'insufficient_stock');
      if (!(await this.repo.addLineDispensed(line.id, r.quantity, tx))) throw new ConflictError(`Quantité déjà délivrée pour ${line.medicamentName}`, 'quantity_exceeds_prescription');
      for (const t of taken) await this.repo.addDispensationItem(d.id, line.id, t.lotId, t.quantity, tx);
      touched.set(line.medicamentId, (touched.get(line.medicamentId) ?? 0) + r.quantity);
    }
    const status = await this.repo.refreshDispensedStatus(p.id, tx);
    const base = this.base(actor);
    await this.events.publish({ type: EventTypes.PHARMACIE_DISPENSED, data: { dispensationId: d.id, prescriptionId: p.id, reference: p.reference, patientId: p.patientId, complete: status === 'DISPENSED' }, ...base }, tx);
    // Alerte de stock bas : seulement au franchissement du seuil, pas à chaque sortie.
    for (const m of await this.repo.findMedicamentsByIds([...touched.keys()])) {
      const after = await this.repo.totalStock(m.id, today, tx);
      if (m.minStock > 0 && after <= m.minStock && after + touched.get(m.id)! > m.minStock) {
        await this.events.publish({ type: EventTypes.STOCK_LOW, data: { medicamentId: m.id, name: m.name, total: after, minStock: m.minStock }, ...base }, tx);
      }
    }
  }

  /** Dossiers fusionnés : les ordonnances suivent le dossier conservé. */
  async onPatientMerged(event: DomainEvent): Promise<void> {
    const d = event.data as { sourceId?: string; targetId?: string };
    if (d.sourceId && d.targetId) await this.repo.reassignPatient(d.sourceId, d.targetId);
  }
}
