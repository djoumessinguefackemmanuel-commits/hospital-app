import type { PrismaClient } from '@prisma/client';
import { dbOf } from '../../../core/database/prisma';
import type { Tx } from '../../../shared/contracts';
import type { NewVisit, TriageRecord, VisitFilter, VisitRecord, VisitStatus, Vitals } from '../models/urgences.model';

export interface UrgencesRepository {
  nextSequence(etablissementId: string, year: number, tx?: Tx): Promise<number>;
  create(input: NewVisit & { status: VisitStatus; triageLevel?: number; triagedAt?: Date; triagedBy?: string; location?: string }, tx?: Tx): Promise<VisitRecord>;
  find(id: string): Promise<VisitRecord | null>;
  list(etablissementId: string, filter: VisitFilter, limit: number, offset: number): Promise<VisitRecord[]>;
  /** Passages non clos, de l'arrivée la plus ancienne à la plus récente. */
  listActive(etablissementId: string): Promise<VisitRecord[]>;
  /** WAITING_TRIAGE ou TRIAGED → TRIAGED (premier triage : fixe l'heure ; re-triage : conserve l'heure d'origine). */
  applyTriage(id: string, data: { level: number; by: string; at: Date; location?: string }, tx?: Tx): Promise<boolean>;
  addTriage(input: { etablissementId: string; visitId: string; level: number; complaint: string; vitals: Vitals; byUserId: string; at: Date }, tx?: Tx): Promise<void>;
  listTriages(visitId: string): Promise<TriageRecord[]>;
  /** TRIAGED → IN_CARE. */
  startCare(id: string, data: { by: string; at: Date; location?: string }, tx?: Tx): Promise<boolean>;
  /** IN_CARE (ou TRIAGED / WAITING_TRIAGE si `allowFrom` les inclut) → CLOSED. */
  close(id: string, from: VisitStatus[], data: { outcome: NonNullable<VisitRecord['outcome']>; note?: string; by: string; at: Date }, tx?: Tx): Promise<boolean>;
  /** Rattache un patient identifié à un passage ouvert à identité provisoire. */
  identify(id: string, patientId: string, tx?: Tx): Promise<boolean>;
  /** Passages en attente de triage depuis avant `before`, non encore alertés. */
  listUntriagedOverdue(before: Date, limit: number): Promise<VisitRecord[]>;
  /** Passages triés (pas encore pris en charge), non alertés. */
  listAwaitingCare(limit: number): Promise<VisitRecord[]>;
  markTriageAlerted(id: string, at: Date, tx?: Tx): Promise<boolean>;
  markCareAlerted(id: string, at: Date, tx?: Tx): Promise<boolean>;
  reassignPatient(fromPatientId: string, toPatientId: string): Promise<number>;
}

export class PrismaUrgencesRepository implements UrgencesRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async nextSequence(etablissementId: string, year: number, tx?: Tx) {
    const row = await dbOf(this.prisma, tx).visitCounter.upsert({
      where: { etablissementId_year: { etablissementId, year } },
      create: { etablissementId, year, last: 1 },
      update: { last: { increment: 1 } },
    });
    return row.last;
  }
  async create(input: NewVisit & { status: VisitStatus; triageLevel?: number; triagedAt?: Date; triagedBy?: string; location?: string }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).visit.create({ data: input })) as VisitRecord;
  }
  async find(id: string) {
    return (await this.prisma.visit.findUnique({ where: { id } })) as VisitRecord | null;
  }
  async list(etablissementId: string, f: VisitFilter, limit: number, offset: number) {
    return (await this.prisma.visit.findMany({
      where: { etablissementId, ...(f.status ? { status: f.status } : {}), ...(f.patientId ? { patientId: f.patientId } : {}) },
      orderBy: { arrivedAt: 'desc' }, take: limit, skip: offset,
    })) as VisitRecord[];
  }
  async listActive(etablissementId: string) {
    return (await this.prisma.visit.findMany({ where: { etablissementId, status: { not: 'CLOSED' } }, orderBy: { arrivedAt: 'asc' }, take: 500 })) as VisitRecord[];
  }
  async applyTriage(id: string, d: { level: number; by: string; at: Date; location?: string }, tx?: Tx) {
    const db = dbOf(this.prisma, tx);
    const first = await db.visit.updateMany({
      where: { id, status: 'WAITING_TRIAGE' },
      data: { status: 'TRIAGED', triageLevel: d.level, triagedAt: d.at, triagedBy: d.by, ...(d.location ? { location: d.location } : {}) },
    });
    if (first.count === 1) return true;
    // Re-triage : le niveau change, l'heure du premier triage reste la référence du délai ; l'alerte de délai est réarmée.
    const again = await db.visit.updateMany({
      where: { id, status: 'TRIAGED' },
      data: { triageLevel: d.level, careAlertedAt: null, ...(d.location ? { location: d.location } : {}) },
    });
    return again.count === 1;
  }
  async addTriage(input: { etablissementId: string; visitId: string; level: number; complaint: string; vitals: Vitals; byUserId: string; at: Date }, tx?: Tx) {
    await dbOf(this.prisma, tx).triage.create({ data: { ...input, vitals: input.vitals as object } });
  }
  async listTriages(visitId: string) {
    return (await this.prisma.triage.findMany({ where: { visitId }, orderBy: { at: 'asc' } })) as unknown as TriageRecord[];
  }
  async startCare(id: string, d: { by: string; at: Date; location?: string }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).visit.updateMany({
      where: { id, status: 'TRIAGED' },
      data: { status: 'IN_CARE', careStartedAt: d.at, careBy: d.by, ...(d.location ? { location: d.location } : {}) },
    })).count === 1;
  }
  async close(id: string, from: VisitStatus[], d: { outcome: NonNullable<VisitRecord['outcome']>; note?: string; by: string; at: Date }, tx?: Tx) {
    return (await dbOf(this.prisma, tx).visit.updateMany({
      where: { id, status: { in: from } },
      data: { status: 'CLOSED', outcome: d.outcome, outcomeNote: d.note ?? null, closedAt: d.at, closedBy: d.by },
    })).count === 1;
  }
  async identify(id: string, patientId: string, tx?: Tx) {
    return (await dbOf(this.prisma, tx).visit.updateMany({ where: { id, patientId: null, status: { not: 'CLOSED' } }, data: { patientId } })).count === 1;
  }
  async listUntriagedOverdue(before: Date, limit: number) {
    return (await this.prisma.visit.findMany({ where: { status: 'WAITING_TRIAGE', triageAlertedAt: null, arrivedAt: { lt: before } }, orderBy: { arrivedAt: 'asc' }, take: limit })) as VisitRecord[];
  }
  async listAwaitingCare(limit: number) {
    return (await this.prisma.visit.findMany({ where: { status: 'TRIAGED', careAlertedAt: null }, orderBy: { triagedAt: 'asc' }, take: limit })) as VisitRecord[];
  }
  async markTriageAlerted(id: string, at: Date, tx?: Tx) {
    return (await dbOf(this.prisma, tx).visit.updateMany({ where: { id, status: 'WAITING_TRIAGE', triageAlertedAt: null }, data: { triageAlertedAt: at } })).count === 1;
  }
  async markCareAlerted(id: string, at: Date, tx?: Tx) {
    return (await dbOf(this.prisma, tx).visit.updateMany({ where: { id, status: 'TRIAGED', careAlertedAt: null }, data: { careAlertedAt: at } })).count === 1;
  }
  async reassignPatient(fromPatientId: string, toPatientId: string) {
    return (await this.prisma.visit.updateMany({ where: { patientId: fromPatientId }, data: { patientId: toPatientId } })).count;
  }
}
