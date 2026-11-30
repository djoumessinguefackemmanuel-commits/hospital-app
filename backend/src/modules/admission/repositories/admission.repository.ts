import type { PrismaClient } from '@prisma/client';
import { dbOf } from '../../../core/database/prisma';
import type { Tx } from '../../../shared/contracts';
import type { AdmissionRecord, AdmissionStatus, NewAdmission } from '../models/admission.model';

export interface AdmissionRepository {
  nextSequence(etablissementId: string, year: number, tx?: Tx): Promise<number>;
  /** Verrou transactionnel par patient : sérialise les admissions concurrentes d'un même patient. */
  lockPatient(patientId: string, tx?: Tx): Promise<void>;
  findActiveForPatient(patientId: string, tx?: Tx): Promise<AdmissionRecord | null>;
  create(input: NewAdmission, tx?: Tx): Promise<AdmissionRecord>;
  findById(id: string): Promise<AdmissionRecord | null>;
  /** Transition conditionnelle : ne s'applique que depuis l'un des statuts `from`. Retourne false sinon. */
  transition(id: string, from: AdmissionStatus[], data: Partial<Pick<AdmissionRecord, 'status' | 'destination' | 'orientedAt' | 'orientedBy' | 'closedAt' | 'cancelReason' | 'note' | 'calledAt' | 'callLocation'>>, tx?: Tx): Promise<boolean>;
  /** Enregistre un appel (compteur atomique) tant que l'admission est en attente. Retourne false sinon. */
  recordCall(id: string, location: string, at: Date, tx?: Tx): Promise<boolean>;
  /** Admissions en attente depuis avant `arrivedBefore` et jamais alertées (tous établissements). */
  listUnalerted(arrivedBefore: Date, limit: number): Promise<AdmissionRecord[]>;
  /** Marque l'alerte émise, une seule fois. Retourne false si déjà marquée ou plus en attente. */
  markAlerted(id: string, at: Date, tx?: Tx): Promise<boolean>;
  listAlerted(etablissementId: string, limit: number): Promise<AdmissionRecord[]>;
  queue(etablissementId: string, destination: string | undefined, limit: number): Promise<AdmissionRecord[]>;
  list(etablissementId: string, filter: { patientId?: string; status?: AdmissionStatus }, limit: number, offset: number): Promise<AdmissionRecord[]>;
  reassignPatient(fromPatientId: string, toPatientId: string): Promise<number>;
}

export class PrismaAdmissionRepository implements AdmissionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async nextSequence(etablissementId: string, year: number, tx?: Tx) {
    const row = await dbOf(this.prisma, tx).admissionCounter.upsert({
      where: { etablissementId_year: { etablissementId, year } },
      create: { etablissementId, year, last: 1 },
      update: { last: { increment: 1 } },
    });
    return row.last;
  }

  async lockPatient(patientId: string, tx?: Tx) {
    await dbOf(this.prisma, tx).$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${patientId}, 727003))`;
  }

  async findActiveForPatient(patientId: string, tx?: Tx) {
    return (await dbOf(this.prisma, tx).admission.findFirst({ where: { patientId, status: { in: ['WAITING', 'ORIENTED'] } } })) as AdmissionRecord | null;
  }

  async create(input: NewAdmission, tx?: Tx) {
    return (await dbOf(this.prisma, tx).admission.create({ data: input })) as AdmissionRecord;
  }

  async findById(id: string) {
    return (await this.prisma.admission.findUnique({ where: { id } })) as AdmissionRecord | null;
  }

  async transition(id: string, from: AdmissionStatus[], data: Parameters<AdmissionRepository['transition']>[2], tx?: Tx) {
    const res = await dbOf(this.prisma, tx).admission.updateMany({ where: { id, status: { in: from } }, data });
    return res.count === 1;
  }

  async recordCall(id: string, location: string, at: Date, tx?: Tx) {
    const res = await dbOf(this.prisma, tx).admission.updateMany({
      where: { id, status: 'WAITING' },
      data: { calledAt: at, callLocation: location, callCount: { increment: 1 } },
    });
    return res.count === 1;
  }

  async listUnalerted(arrivedBefore: Date, limit: number) {
    return (await this.prisma.admission.findMany({ where: { status: 'WAITING', alertedAt: null, arrivedAt: { lt: arrivedBefore } }, orderBy: { arrivedAt: 'asc' }, take: limit })) as AdmissionRecord[];
  }

  async markAlerted(id: string, at: Date, tx?: Tx) {
    const res = await dbOf(this.prisma, tx).admission.updateMany({ where: { id, status: 'WAITING', alertedAt: null }, data: { alertedAt: at } });
    return res.count === 1;
  }

  async listAlerted(etablissementId: string, limit: number) {
    return (await this.prisma.admission.findMany({ where: { etablissementId, status: 'WAITING', alertedAt: { not: null } }, orderBy: { arrivedAt: 'asc' }, take: limit })) as AdmissionRecord[];
  }

  async queue(etablissementId: string, destination: string | undefined, limit: number) {
    const rows = await this.prisma.admission.findMany({
      where: { etablissementId, status: { in: ['WAITING', 'ORIENTED'] }, ...(destination ? { destination } : {}) },
      take: limit,
    });
    return rows as AdmissionRecord[];
  }

  async list(etablissementId: string, f: { patientId?: string; status?: AdmissionStatus }, limit: number, offset: number) {
    return (await this.prisma.admission.findMany({
      where: { etablissementId, ...(f.patientId ? { patientId: f.patientId } : {}), ...(f.status ? { status: f.status } : {}) },
      orderBy: { arrivedAt: 'desc' }, take: limit, skip: offset,
    })) as AdmissionRecord[];
  }

  async reassignPatient(fromPatientId: string, toPatientId: string) {
    return (await this.prisma.admission.updateMany({ where: { patientId: fromPatientId }, data: { patientId: toPatientId } })).count;
  }
}
