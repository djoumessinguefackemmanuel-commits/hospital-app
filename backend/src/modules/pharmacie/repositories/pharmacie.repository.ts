import type { PrismaClient } from '@prisma/client';
import { ConflictError } from '../../../core/errors/app-error';
import { dbOf } from '../../../core/database/prisma';
import type { EncounterType, Tx } from '../../../shared/contracts';
import type { DispensationRecord, InteractionLevel, InteractionRecord, LotRecord, MedicamentRecord, PrescriptionRecord, PrescriptionStatus } from '../models/pharmacie.model';

export interface NewLine { medicament: MedicamentRecord; dosage: string; quantity: number; durationDays?: number; instructions?: string }

export interface PharmacieRepository {
  createMedicament(input: { etablissementId: string; code: string; name: string; form: string; strength?: string; unit: string; narcotic: boolean; minStock: number }): Promise<MedicamentRecord>;
  findMedicament(id: string): Promise<MedicamentRecord | null>;
  findMedicamentsByCodes(etablissementId: string, codes: string[]): Promise<MedicamentRecord[]>;
  findMedicamentsByIds(ids: string[]): Promise<MedicamentRecord[]>;
  listMedicaments(etablissementId: string, includeInactive: boolean): Promise<MedicamentRecord[]>;
  setMedicamentActive(id: string, etablissementId: string, active: boolean): Promise<boolean>;

  createInteraction(a: string, b: string, level: InteractionLevel, note?: string): Promise<InteractionRecord>;
  listInteractions(etablissementId: string): Promise<InteractionRecord[]>;
  /** Interactions au sein de `within`, et entre `within` et `others`. */
  findInteractions(within: string[], others: string[]): Promise<InteractionRecord[]>;

  receiveStock(input: { medicamentId: string; lotNumber: string; expiryDate: Date; quantity: number; by: string }): Promise<LotRecord>;
  listLots(medicamentIds: string[], today: Date): Promise<LotRecord[]>;
  expiringLots(etablissementId: string, before: Date): Promise<(LotRecord & { medicamentName: string })[]>;
  totalStock(medicamentId: string, today: Date, tx?: Tx): Promise<number>;
  /** Sortie de stock, premier périmé premier sorti, lots périmés exclus. Null si le stock est insuffisant. */
  takeStock(medicamentId: string, quantity: number, today: Date, by: string, reference: string, tx: Tx): Promise<{ lotId: string; quantity: number }[] | null>;

  nextSequence(etablissementId: string, year: number, tx?: Tx): Promise<number>;
  createPrescription(input: { etablissementId: string; reference: string; patientId: string; prescriberId: string; note?: string; sourceType?: EncounterType; sourceId?: string; lines: NewLine[] }, tx?: Tx): Promise<PrescriptionRecord>;
  findPrescription(id: string): Promise<PrescriptionRecord | null>;
  listPrescriptions(etablissementId: string, f: { status?: PrescriptionStatus; patientId?: string }, limit: number, offset: number): Promise<PrescriptionRecord[]>;
  /** Médicaments des ordonnances en cours du patient (validées, pas terminées). */
  openMedicamentIds(patientId: string, excludePrescriptionId: string): Promise<string[]>;
  validate(id: string, d: { by: string; at: Date; warnings: unknown }, tx?: Tx): Promise<boolean>;
  reject(id: string, d: { by: string; at: Date; reason: string }, tx?: Tx): Promise<boolean>;
  cancel(id: string, d: { by: string; at: Date; reason: string }, tx?: Tx): Promise<boolean>;
  /** Passe à DISPENSED ou PARTIALLY_DISPENSED selon les lignes. */
  refreshDispensedStatus(id: string, tx: Tx): Promise<PrescriptionStatus>;
  addLineDispensed(lineId: string, quantity: number, tx: Tx): Promise<boolean>;

  findDispensationByKey(etablissementId: string, key: string): Promise<DispensationRecord | null>;
  findDispensation(id: string): Promise<DispensationRecord | null>;
  createDispensation(input: { etablissementId: string; prescriptionId: string; idempotencyKey: string; status: 'AWAITING_COUNTERSIGN' | 'DONE'; requested: { lineId: string; quantity: number }[]; dispensedBy: string; doneAt?: Date }, tx?: Tx): Promise<DispensationRecord>;
  addDispensationItem(dispensationId: string, lineId: string, lotId: string, quantity: number, tx: Tx): Promise<void>;
  completeDispensation(id: string, by: string, at: Date, tx: Tx): Promise<boolean>;
  reassignPatient(from: string, to: string): Promise<number>;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export class PrismaPharmacieRepository implements PharmacieRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createMedicament(input: Parameters<PharmacieRepository['createMedicament']>[0]) {
    return (await this.prisma.medicament.create({ data: input })) as MedicamentRecord;
  }
  async findMedicament(id: string) { return (await this.prisma.medicament.findUnique({ where: { id } })) as MedicamentRecord | null; }
  async findMedicamentsByCodes(etablissementId: string, codes: string[]) {
    return (await this.prisma.medicament.findMany({ where: { etablissementId, code: { in: codes } } })) as MedicamentRecord[];
  }
  async findMedicamentsByIds(ids: string[]) { return (await this.prisma.medicament.findMany({ where: { id: { in: ids } } })) as MedicamentRecord[]; }
  async listMedicaments(etablissementId: string, includeInactive: boolean) {
    return (await this.prisma.medicament.findMany({ where: { etablissementId, ...(includeInactive ? {} : { active: true }) }, orderBy: { code: 'asc' } })) as MedicamentRecord[];
  }
  async setMedicamentActive(id: string, etablissementId: string, active: boolean) {
    return (await this.prisma.medicament.updateMany({ where: { id, etablissementId }, data: { active } })).count === 1;
  }

  async createInteraction(a: string, b: string, level: InteractionLevel, note?: string) {
    const [medicamentAId, medicamentBId] = a < b ? [a, b] : [b, a];
    return (await this.prisma.interaction.upsert({
      where: { medicamentAId_medicamentBId: { medicamentAId, medicamentBId } },
      create: { medicamentAId, medicamentBId, level, note },
      update: { level, note },
      include: { a: { select: { name: true } }, b: { select: { name: true } } },
    })) as InteractionRecord;
  }
  async listInteractions(etablissementId: string) {
    return (await this.prisma.interaction.findMany({ where: { a: { etablissementId } }, include: { a: { select: { name: true } }, b: { select: { name: true } } } })) as InteractionRecord[];
  }
  async findInteractions(within: string[], others: string[]) {
    return (await this.prisma.interaction.findMany({
      where: { OR: [{ medicamentAId: { in: within }, medicamentBId: { in: within } }, { medicamentAId: { in: within }, medicamentBId: { in: others } }, { medicamentAId: { in: others }, medicamentBId: { in: within } }] },
      include: { a: { select: { name: true } }, b: { select: { name: true } } },
    })) as InteractionRecord[];
  }

  async receiveStock(i: { medicamentId: string; lotNumber: string; expiryDate: Date; quantity: number; by: string }) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.stockLot.findUnique({ where: { medicamentId_lotNumber: { medicamentId: i.medicamentId, lotNumber: i.lotNumber } } });
      if (existing && iso(existing.expiryDate) !== iso(i.expiryDate)) throw new ConflictError('Ce numéro de lot existe déjà avec une autre date de péremption', 'lot_expiry_mismatch');
      const lot = existing
        ? await tx.stockLot.update({ where: { id: existing.id }, data: { quantity: { increment: i.quantity } } })
        : await tx.stockLot.create({ data: { medicamentId: i.medicamentId, lotNumber: i.lotNumber, expiryDate: i.expiryDate, quantity: i.quantity } });
      await tx.stockMovement.create({ data: { lotId: lot.id, direction: 'IN', quantity: i.quantity, reason: 'RECEIPT', byUserId: i.by } });
      return lot as LotRecord;
    });
  }
  async listLots(medicamentIds: string[], today: Date) {
    return (await this.prisma.stockLot.findMany({ where: { medicamentId: { in: medicamentIds }, quantity: { gt: 0 }, expiryDate: { gt: today } }, orderBy: { expiryDate: 'asc' } })) as LotRecord[];
  }
  async expiringLots(etablissementId: string, before: Date) {
    const rows = await this.prisma.stockLot.findMany({ where: { medicament: { etablissementId }, quantity: { gt: 0 }, expiryDate: { lte: before } }, include: { medicament: { select: { name: true } } }, orderBy: { expiryDate: 'asc' } });
    return rows.map(({ medicament, ...l }) => ({ ...l, medicamentName: medicament.name })) as (LotRecord & { medicamentName: string })[];
  }
  async totalStock(medicamentId: string, today: Date, tx?: Tx) {
    const r = await dbOf(this.prisma, tx).stockLot.aggregate({ where: { medicamentId, expiryDate: { gt: today } }, _sum: { quantity: true } });
    return r._sum.quantity ?? 0;
  }
  async takeStock(medicamentId: string, quantity: number, today: Date, by: string, reference: string, tx: Tx) {
    const db = dbOf(this.prisma, tx);
    const lots = await db.stockLot.findMany({ where: { medicamentId, quantity: { gt: 0 }, expiryDate: { gt: today } }, orderBy: [{ expiryDate: 'asc' }, { lotNumber: 'asc' }] });
    let remaining = quantity;
    const taken: { lotId: string; quantity: number }[] = [];
    for (const lot of lots) {
      if (remaining === 0) break;
      const n = Math.min(lot.quantity, remaining);
      // Décrément conditionnel : jamais de stock négatif, même si un autre poste vient de prélever dans le lot.
      const r = await db.stockLot.updateMany({ where: { id: lot.id, quantity: { gte: n } }, data: { quantity: { decrement: n } } });
      if (r.count !== 1) throw new ConflictError('Le stock vient de changer, recommencez', 'stock_contention');
      await db.stockMovement.create({ data: { lotId: lot.id, direction: 'OUT', quantity: n, reason: 'DISPENSATION', reference, byUserId: by } });
      taken.push({ lotId: lot.id, quantity: n });
      remaining -= n;
    }
    return remaining === 0 ? taken : null;
  }

  async nextSequence(etablissementId: string, year: number, tx?: Tx) {
    const row = await dbOf(this.prisma, tx).prescriptionCounter.upsert({
      where: { etablissementId_year: { etablissementId, year } }, create: { etablissementId, year, last: 1 }, update: { last: { increment: 1 } },
    });
    return row.last;
  }
  async createPrescription(input: Parameters<PharmacieRepository['createPrescription']>[0], tx?: Tx) {
    const { lines, ...data } = input;
    return (await dbOf(this.prisma, tx).prescription.create({
      data: { ...data, lines: { create: lines.map((l) => ({ medicamentId: l.medicament.id, medicamentName: l.medicament.name, unit: l.medicament.unit, narcotic: l.medicament.narcotic, dosage: l.dosage, quantityPrescribed: l.quantity, durationDays: l.durationDays, instructions: l.instructions })) } },
      include: { lines: true },
    })) as unknown as PrescriptionRecord;
  }
  async findPrescription(id: string) {
    return (await this.prisma.prescription.findUnique({ where: { id }, include: { lines: { orderBy: { medicamentName: 'asc' } }, dispensations: { include: { items: true }, orderBy: { createdAt: 'asc' } } } })) as unknown as PrescriptionRecord | null;
  }
  async listPrescriptions(etablissementId: string, f: { status?: PrescriptionStatus; patientId?: string }, limit: number, offset: number) {
    return (await this.prisma.prescription.findMany({ where: { etablissementId, ...(f.status ? { status: f.status } : {}), ...(f.patientId ? { patientId: f.patientId } : {}) }, orderBy: { createdAt: 'desc' }, take: limit, skip: offset })) as unknown as PrescriptionRecord[];
  }
  async openMedicamentIds(patientId: string, excludePrescriptionId: string) {
    const rows = await this.prisma.prescriptionLine.findMany({ where: { prescription: { patientId, id: { not: excludePrescriptionId }, status: { in: ['VALIDATED', 'PARTIALLY_DISPENSED'] } } }, select: { medicamentId: true }, distinct: ['medicamentId'] });
    return rows.map((r) => r.medicamentId);
  }
  async validate(id: string, d: { by: string; at: Date; warnings: unknown }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).prescription.updateMany({ where: { id, status: 'PRESCRIBED' }, data: { status: 'VALIDATED', validatedBy: d.by, validatedAt: d.at, warnings: d.warnings as never } })).count === 1;
  }
  async reject(id: string, d: { by: string; at: Date; reason: string }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).prescription.updateMany({ where: { id, status: 'PRESCRIBED' }, data: { status: 'REJECTED', rejectedBy: d.by, rejectedAt: d.at, rejectReason: d.reason } })).count === 1;
  }
  async cancel(id: string, d: { by: string; at: Date; reason: string }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).prescription.updateMany({ where: { id, status: { in: ['PRESCRIBED', 'VALIDATED'] } }, data: { status: 'CANCELLED', cancelledBy: d.by, cancelledAt: d.at, cancelReason: d.reason } })).count === 1;
  }
  async refreshDispensedStatus(id: string, tx: Tx) {
    const db = dbOf(this.prisma, tx);
    const lines = await db.prescriptionLine.findMany({ where: { prescriptionId: id } });
    const status: PrescriptionStatus = lines.every((l) => l.quantityDispensed >= l.quantityPrescribed) ? 'DISPENSED' : 'PARTIALLY_DISPENSED';
    const r = await db.prescription.updateMany({ where: { id, status: { in: ['VALIDATED', 'PARTIALLY_DISPENSED'] } }, data: { status } });
    if (r.count !== 1) throw new ConflictError('L\'ordonnance a changé pendant la dispensation (annulée ?)', 'prescription_not_dispensable');
    return status;
  }
  async addLineDispensed(lineId: string, quantity: number, tx: Tx) {
    const n = await dbOf(this.prisma, tx).$executeRaw`UPDATE "pharmacie"."prescription_lines" SET "quantity_dispensed" = "quantity_dispensed" + ${quantity} WHERE "id" = ${lineId}::uuid AND "quantity_dispensed" + ${quantity} <= "quantity_prescribed"`;
    return n === 1;
  }

  async findDispensationByKey(etablissementId: string, key: string) {
    return (await this.prisma.dispensation.findUnique({ where: { etablissementId_idempotencyKey: { etablissementId, idempotencyKey: key } }, include: { items: true } })) as unknown as DispensationRecord | null;
  }
  async findDispensation(id: string) {
    return (await this.prisma.dispensation.findUnique({ where: { id }, include: { items: true } })) as unknown as DispensationRecord | null;
  }
  async createDispensation(input: Parameters<PharmacieRepository['createDispensation']>[0], tx?: Tx) {
    return (await dbOf(this.prisma, tx).dispensation.create({ data: { ...input, requested: input.requested as never }, include: { items: true } })) as unknown as DispensationRecord;
  }
  async addDispensationItem(dispensationId: string, lineId: string, lotId: string, quantity: number, tx: Tx) {
    await dbOf(this.prisma, tx).dispensationItem.create({ data: { dispensationId, lineId, lotId, quantity } });
  }
  async completeDispensation(id: string, by: string, at: Date, tx: Tx) {
    return (await dbOf(this.prisma, tx).dispensation.updateMany({ where: { id, status: 'AWAITING_COUNTERSIGN' }, data: { status: 'DONE', countersignedBy: by, countersignedAt: at, doneAt: at } })).count === 1;
  }
  async reassignPatient(from: string, to: string) {
    return (await this.prisma.prescription.updateMany({ where: { patientId: from }, data: { patientId: to } })).count;
  }
}
