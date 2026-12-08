import { Prisma, type PrismaClient } from '@prisma/client';
import { dbOf } from '../../../core/database/prisma';
import { ConflictError } from '../../../core/errors/app-error';
import type { Tx } from '../../../shared/contracts';
import type { BedFilter, BedRecord, BedStatus, MovementRecord, NewMovement, NewStay, RoomRecord, StayFilter, StayRecord, WardOccupancy, WardRecord } from '../models/hospitalisation.model';

export interface HospitalisationRepository {
  createWard(etablissementId: string, code: string, name: string): Promise<WardRecord>;
  findWard(id: string): Promise<WardRecord | null>;
  listWards(etablissementId: string): Promise<WardRecord[]>;
  createRoom(etablissementId: string, wardId: string, code: string): Promise<RoomRecord>;
  findRoom(id: string): Promise<RoomRecord | null>;
  createBed(etablissementId: string, wardId: string, roomId: string, code: string): Promise<BedRecord>;
  findBed(id: string): Promise<BedRecord | null>;
  listBeds(etablissementId: string, filter: BedFilter, limit: number, offset: number): Promise<BedRecord[]>;
  /** Transition conditionnelle d'un lit ; false si son statut n'est pas l'un des `from`. */
  transitionBed(id: string, from: BedStatus[], to: BedStatus, tx?: Tx): Promise<boolean>;
  occupancy(etablissementId: string): Promise<WardOccupancy[]>;

  nextSequence(etablissementId: string, year: number, tx?: Tx): Promise<number>;
  findStay(id: string): Promise<StayRecord | null>;
  findStayByAdmission(admissionId: string): Promise<StayRecord | null>;
  /** Création idempotente (admission_id unique) : null si le séjour existe déjà ou si le patient a déjà un séjour actif. */
  createStay(input: NewStay, tx?: Tx): Promise<StayRecord | null>;
  listStays(etablissementId: string, filter: StayFilter, limit: number, offset: number): Promise<StayRecord[]>;
  listPending(etablissementId: string, limit: number): Promise<StayRecord[]>;
  /** PENDING_BED → ADMITTED dans `bedId`. */
  assignStay(id: string, bedId: string, at: Date, tx?: Tx): Promise<boolean>;
  /** ADMITTED dans `fromBedId` → ADMITTED dans `toBedId`. */
  moveStay(id: string, fromBedId: string, toBedId: string, tx?: Tx): Promise<boolean>;
  /** ADMITTED → DISCHARGED. */
  dischargeStay(id: string, data: { reason: string; note?: string; by: string; at: Date }, tx?: Tx): Promise<boolean>;
  addMovement(input: NewMovement, tx?: Tx): Promise<void>;
  listMovements(stayId: string): Promise<MovementRecord[]>;
  /** Séjours en cours (en attente de lit ou hospitalisé) d'un dossier. */
  listActiveByPatient(patientId: string, tx?: Tx): Promise<StayRecord[]>;
  /** PENDING_BED → CANCELLED. */
  cancelPending(id: string, reason: string, at: Date, tx?: Tx): Promise<boolean>;
  /** Rattache les séjours de `from` à `to` ; `onlyClosed` limite aux séjours clos (discharged/cancelled). */
  reassignPatient(fromPatientId: string, toPatientId: string, onlyClosed: boolean, tx?: Tx): Promise<number>;
}

const isUnique = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

export class PrismaHospitalisationRepository implements HospitalisationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async createWard(etablissementId: string, code: string, name: string) {
    try {
      return await this.prisma.ward.create({ data: { etablissementId, code, name } });
    } catch (e) {
      if (isUnique(e)) throw new ConflictError('Ce code de pavillon existe déjà', 'ward_exists');
      throw e;
    }
  }
  async findWard(id: string) {
    return this.prisma.ward.findUnique({ where: { id } });
  }
  async listWards(etablissementId: string) {
    return this.prisma.ward.findMany({ where: { etablissementId }, orderBy: { code: 'asc' } });
  }
  async createRoom(etablissementId: string, wardId: string, code: string) {
    try {
      return await this.prisma.room.create({ data: { etablissementId, wardId, code } });
    } catch (e) {
      if (isUnique(e)) throw new ConflictError('Ce code de chambre existe déjà dans le pavillon', 'room_exists');
      throw e;
    }
  }
  async findRoom(id: string) {
    return this.prisma.room.findUnique({ where: { id } });
  }
  async createBed(etablissementId: string, wardId: string, roomId: string, code: string) {
    try {
      return (await this.prisma.bed.create({ data: { etablissementId, wardId, roomId, code } })) as BedRecord;
    } catch (e) {
      if (isUnique(e)) throw new ConflictError('Ce code de lit existe déjà', 'bed_exists');
      throw e;
    }
  }
  async findBed(id: string) {
    return (await this.prisma.bed.findUnique({ where: { id } })) as BedRecord | null;
  }
  async listBeds(etablissementId: string, f: BedFilter, limit: number, offset: number) {
    return (await this.prisma.bed.findMany({
      where: { etablissementId, ...(f.wardId ? { wardId: f.wardId } : {}), ...(f.status ? { status: f.status } : {}) },
      orderBy: { code: 'asc' }, take: limit, skip: offset,
    })) as BedRecord[];
  }
  async transitionBed(id: string, from: BedStatus[], to: BedStatus, tx?: Tx) {
    return (await dbOf(this.prisma, tx).bed.updateMany({ where: { id, status: { in: from } }, data: { status: to } })).count === 1;
  }

  async occupancy(etablissementId: string) {
    const [wards, groups] = await Promise.all([
      this.prisma.ward.findMany({ where: { etablissementId }, orderBy: { code: 'asc' } }),
      this.prisma.bed.groupBy({ by: ['wardId', 'status'], where: { etablissementId }, _count: { _all: true } }),
    ]);
    return wards.map((w) => {
      const n = (s: BedStatus) => groups.find((g) => g.wardId === w.id && g.status === s)?._count._all ?? 0;
      const [available, occupied, cleaning, outOfService] = [n('AVAILABLE'), n('OCCUPIED'), n('CLEANING'), n('OUT_OF_SERVICE')];
      const total = available + occupied + cleaning + outOfService;
      const inService = total - outOfService;
      return { wardId: w.id, code: w.code, name: w.name, total, available, occupied, cleaning, outOfService, occupancyRate: inService === 0 ? 0 : Math.round((occupied / inService) * 100) };
    });
  }

  async nextSequence(etablissementId: string, year: number, tx?: Tx) {
    const row = await dbOf(this.prisma, tx).stayCounter.upsert({
      where: { etablissementId_year: { etablissementId, year } },
      create: { etablissementId, year, last: 1 },
      update: { last: { increment: 1 } },
    });
    return row.last;
  }
  async findStay(id: string) {
    return (await this.prisma.stay.findUnique({ where: { id } })) as StayRecord | null;
  }
  async findStayByAdmission(admissionId: string) {
    return (await this.prisma.stay.findUnique({ where: { admissionId } })) as StayRecord | null;
  }
  async createStay(input: NewStay, tx?: Tx) {
    const db = dbOf(this.prisma, tx);
    // Un doublon (rejeu d'événement, patient déjà hospitalisé) ne doit pas faire échouer la transaction : on le détecte d'abord.
    const dup = await db.stay.findFirst({ where: { OR: [{ admissionId: input.admissionId }, { patientId: input.patientId, status: { in: ['PENDING_BED', 'ADMITTED'] } }] }, select: { id: true } });
    if (dup) return null;
    return (await db.stay.create({ data: input })) as StayRecord;
  }
  async listStays(etablissementId: string, f: StayFilter, limit: number, offset: number) {
    return (await this.prisma.stay.findMany({
      where: { etablissementId, ...(f.status ? { status: f.status } : {}), ...(f.patientId ? { patientId: f.patientId } : {}), ...(f.wardId ? { bed: { wardId: f.wardId } } : {}) },
      orderBy: { requestedAt: 'desc' }, take: limit, skip: offset,
    })) as StayRecord[];
  }
  async listPending(etablissementId: string, limit: number) {
    return (await this.prisma.stay.findMany({ where: { etablissementId, status: 'PENDING_BED' }, orderBy: { requestedAt: 'asc' }, take: limit })) as StayRecord[];
  }
  async assignStay(id: string, bedId: string, at: Date, tx?: Tx) {
    return (await dbOf(this.prisma, tx).stay.updateMany({ where: { id, status: 'PENDING_BED' }, data: { status: 'ADMITTED', bedId, admittedAt: at } })).count === 1;
  }
  async moveStay(id: string, fromBedId: string, toBedId: string, tx?: Tx) {
    return (await dbOf(this.prisma, tx).stay.updateMany({ where: { id, status: 'ADMITTED', bedId: fromBedId }, data: { bedId: toBedId } })).count === 1;
  }
  async dischargeStay(id: string, d: { reason: string; note?: string; by: string; at: Date }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).stay.updateMany({
      where: { id, status: 'ADMITTED' },
      data: { status: 'DISCHARGED', dischargedAt: d.at, dischargeReason: d.reason, dischargeNote: d.note ?? null, dischargedBy: d.by },
    })).count === 1;
  }
  async addMovement(input: NewMovement, tx?: Tx) {
    await dbOf(this.prisma, tx).bedMovement.create({ data: input });
  }
  async listMovements(stayId: string) {
    return (await this.prisma.bedMovement.findMany({ where: { stayId }, orderBy: { occurredAt: 'asc' } })) as unknown as MovementRecord[];
  }
  async listActiveByPatient(patientId: string, tx?: Tx) {
    return (await dbOf(this.prisma, tx).stay.findMany({ where: { patientId, status: { in: ['PENDING_BED', 'ADMITTED'] } } })) as StayRecord[];
  }
  async cancelPending(id: string, reason: string, at: Date, tx?: Tx) {
    return (await dbOf(this.prisma, tx).stay.updateMany({ where: { id, status: 'PENDING_BED' }, data: { status: 'CANCELLED', cancelReason: reason, cancelledAt: at } })).count === 1;
  }
  async reassignPatient(fromPatientId: string, toPatientId: string, onlyClosed: boolean, tx?: Tx) {
    const where = onlyClosed ? { patientId: fromPatientId, status: { in: ['DISCHARGED', 'CANCELLED'] as ('DISCHARGED' | 'CANCELLED')[] } } : { patientId: fromPatientId };
    return (await dbOf(this.prisma, tx).stay.updateMany({ where, data: { patientId: toPatientId } })).count;
  }
}
