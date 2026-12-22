import type { PrismaClient } from '@prisma/client';
import { dbOf } from '../../../core/database/prisma';
import type { Tx } from '../../../shared/contracts';
import type { AnalyteRecord, OrderFilter, OrderPriority, OrderRecord, OrderStatus, RangeSex, ResultFlag } from '../models/laboratoire.model';

export interface NewRange { sex?: RangeSex; ageMinDays: number; ageMaxDays?: number; low?: number; high?: number }

export interface LaboratoireRepository {
  createAnalyte(input: { etablissementId: string; code: string; name: string; unit: string; ranges: NewRange[] }, tx?: Tx): Promise<AnalyteRecord>;
  addRange(analyteId: string, range: NewRange): Promise<void>;
  setAnalyteActive(id: string, etablissementId: string, active: boolean): Promise<boolean>;
  listAnalytes(etablissementId: string, includeInactive: boolean): Promise<AnalyteRecord[]>;
  findAnalytes(etablissementId: string, codes: string[]): Promise<AnalyteRecord[]>;
  findAnalyte(id: string): Promise<AnalyteRecord | null>;

  nextSequence(etablissementId: string, year: number, tx?: Tx): Promise<number>;
  createOrder(input: { etablissementId: string; reference: string; patientId: string; orderedBy: string; priority: OrderPriority; clinicalNote?: string; analytes: AnalyteRecord[] }, tx?: Tx): Promise<OrderRecord>;
  findOrder(id: string): Promise<OrderRecord | null>;
  listOrders(etablissementId: string, filter: OrderFilter, limit: number, offset: number): Promise<OrderRecord[]>;

  /** ORDERED ou REJECTED → COLLECTED, avec un nouveau code-barres (une collecte de plus). */
  collect(id: string, data: { by: string; at: Date }, tx?: Tx): Promise<{ barcode: string } | null>;
  /** COLLECTED → RECEIVED. */
  receive(id: string, data: { by: string; at: Date }, tx?: Tx): Promise<boolean>;
  /** COLLECTED ou RECEIVED → REJECTED. */
  reject(id: string, data: { by: string; at: Date; reason: string }, tx?: Tx): Promise<boolean>;
  /** Enregistre des valeurs (écrase une saisie précédente non validée). */
  saveResults(orderId: string, rows: { itemId: string; value: number; flag: ResultFlag; comment?: string; by: string; at: Date }[], tx?: Tx): Promise<void>;
  /** RECEIVED/IN_ANALYSIS/RESULTED → nouveau statut ; faux si la demande a changé entre-temps (ex. validée). */
  setAnalysisStatus(id: string, status: 'IN_ANALYSIS' | 'RESULTED', tx?: Tx): Promise<boolean>;
  /** RESULTED → VALIDATED. */
  validate(id: string, data: { by: string | null; at: Date; auto: boolean }, tx?: Tx): Promise<boolean>;
  /** Marque l'alerte critique ; vrai pour le seul appelant qui l'a posée. */
  markCriticalAlerted(id: string, at: Date, tx?: Tx): Promise<boolean>;
  reassignPatient(fromPatientId: string, toPatientId: string): Promise<number>;
}


export class PrismaLaboratoireRepository implements LaboratoireRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createAnalyte(input: { etablissementId: string; code: string; name: string; unit: string; ranges: NewRange[] }, tx?: Tx) {
    const { ranges, ...data } = input;
    return (await dbOf(this.prisma, tx).analyte.create({ data: { ...data, ranges: { create: ranges } }, include: { ranges: true } })) as AnalyteRecord;
  }
  async addRange(analyteId: string, r: NewRange) {
    await this.prisma.analyteRange.create({ data: { analyteId, ...r } });
  }
  async setAnalyteActive(id: string, etablissementId: string, active: boolean) {
    return (await this.prisma.analyte.updateMany({ where: { id, etablissementId }, data: { active } })).count === 1;
  }
  async listAnalytes(etablissementId: string, includeInactive: boolean) {
    return (await this.prisma.analyte.findMany({ where: { etablissementId, ...(includeInactive ? {} : { active: true }) }, include: { ranges: true }, orderBy: { code: 'asc' } })) as AnalyteRecord[];
  }
  async findAnalytes(etablissementId: string, codes: string[]) {
    return (await this.prisma.analyte.findMany({ where: { etablissementId, code: { in: codes } }, include: { ranges: true } })) as AnalyteRecord[];
  }
  async findAnalyte(id: string) {
    return (await this.prisma.analyte.findUnique({ where: { id }, include: { ranges: true } })) as AnalyteRecord | null;
  }

  async nextSequence(etablissementId: string, year: number, tx?: Tx) {
    const row = await dbOf(this.prisma, tx).orderCounter.upsert({
      where: { etablissementId_year: { etablissementId, year } },
      create: { etablissementId, year, last: 1 },
      update: { last: { increment: 1 } },
    });
    return row.last;
  }
  async createOrder(input: { etablissementId: string; reference: string; patientId: string; orderedBy: string; priority: OrderPriority; clinicalNote?: string; analytes: AnalyteRecord[] }, tx?: Tx) {
    const { analytes, ...data } = input;
    const row = await dbOf(this.prisma, tx).labOrder.create({
      data: { ...data, items: { create: analytes.map((a) => ({ analyteId: a.id, analyteCode: a.code, analyteName: a.name, unit: a.unit })) } },
      include: { items: true },
    });
    return row as unknown as OrderRecord;
  }
  async findOrder(id: string) {
    return (await this.prisma.labOrder.findUnique({ where: { id }, include: { items: { orderBy: { analyteCode: 'asc' } } } })) as unknown as OrderRecord | null;
  }
  async listOrders(etablissementId: string, f: OrderFilter, limit: number, offset: number) {
    return (await this.prisma.labOrder.findMany({
      where: { etablissementId, ...(f.status ? { status: f.status } : {}), ...(f.patientId ? { patientId: f.patientId } : {}), ...(f.priority ? { priority: f.priority } : {}) },
      orderBy: { createdAt: 'desc' }, take: limit, skip: offset,
    })) as unknown as OrderRecord[];
  }

  async collect(id: string, d: { by: string; at: Date }, tx?: Tx) {
    const db = dbOf(this.prisma, tx);
    const r = await db.labOrder.updateMany({
      where: { id, status: { in: ['ORDERED', 'REJECTED'] } },
      data: { status: 'COLLECTED', collectedAt: d.at, collectedBy: d.by, collectionCount: { increment: 1 }, receivedAt: null, receivedBy: null, rejectedAt: null, rejectedBy: null, rejectionReason: null },
    });
    if (r.count !== 1) return null;
    // Le code-barres suit le compteur de collectes : un nouvel échantillon après rejet a un nouveau code.
    const o = await db.labOrder.findUniqueOrThrow({ where: { id }, select: { reference: true, collectionCount: true } });
    const barcode = `${o.reference}-${o.collectionCount}`;
    await db.labOrder.update({ where: { id }, data: { sampleBarcode: barcode } });
    return { barcode };
  }
  async receive(id: string, d: { by: string; at: Date }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).labOrder.updateMany({ where: { id, status: 'COLLECTED' }, data: { status: 'RECEIVED', receivedAt: d.at, receivedBy: d.by } })).count === 1;
  }
  async reject(id: string, d: { by: string; at: Date; reason: string }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).labOrder.updateMany({
      where: { id, status: { in: ['COLLECTED', 'RECEIVED'] } },
      data: { status: 'REJECTED', rejectedAt: d.at, rejectedBy: d.by, rejectionReason: d.reason },
    })).count === 1;
  }
  async saveResults(orderId: string, rows: { itemId: string; value: number; flag: ResultFlag; comment?: string; by: string; at: Date }[], tx?: Tx) {
    const db = dbOf(this.prisma, tx);
    for (const r of rows) {
      await db.orderItem.update({ where: { id: r.itemId, orderId }, data: { value: r.value, flag: r.flag, comment: r.comment ?? null, enteredBy: r.by, enteredAt: r.at } });
    }
  }
  async setAnalysisStatus(id: string, status: 'IN_ANALYSIS' | 'RESULTED', tx?: Tx) {
    const from: OrderStatus[] = ['RECEIVED', 'IN_ANALYSIS', 'RESULTED'];
    return (await dbOf(this.prisma, tx).labOrder.updateMany({ where: { id, status: { in: from } }, data: { status } })).count === 1;
  }
  async validate(id: string, d: { by: string | null; at: Date; auto: boolean }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).labOrder.updateMany({ where: { id, status: 'RESULTED' }, data: { status: 'VALIDATED', validatedAt: d.at, validatedBy: d.by, autoValidated: d.auto } })).count === 1;
  }
  async markCriticalAlerted(id: string, at: Date, tx?: Tx) {
    return (await dbOf(this.prisma, tx).labOrder.updateMany({ where: { id, criticalAlertedAt: null }, data: { criticalAlertedAt: at } })).count === 1;
  }
  async reassignPatient(fromPatientId: string, toPatientId: string) {
    return (await this.prisma.labOrder.updateMany({ where: { patientId: fromPatientId }, data: { patientId: toPatientId } })).count;
  }
}
