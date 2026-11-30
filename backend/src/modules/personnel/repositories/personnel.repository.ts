import type { PrismaClient } from '@prisma/client';
import type { StaffChannel } from '../../../shared/contracts';
import type { StaffProfileInput, StaffProfileRecord } from '../models/personnel.model';

export interface PersonnelRepository {
  findByUser(userId: string): Promise<StaffProfileRecord | null>;
  findByUsers(userIds: string[], etablissementId: string): Promise<StaffProfileRecord[]>;
  list(etablissementId: string, limit: number, offset: number): Promise<StaffProfileRecord[]>;
  /** Crée ou met à jour (une ligne par utilisateur) ; seuls les champs fournis changent. */
  upsert(etablissementId: string, userId: string, input: StaffProfileInput, by: string): Promise<StaffProfileRecord>;
}

type Row = Omit<StaffProfileRecord, 'channels'> & { channels: string[] };
const toRecord = (r: Row): StaffProfileRecord => ({ ...r, channels: r.channels.filter((c): c is StaffChannel => c === 'EMAIL' || c === 'SMS') });

export class PrismaPersonnelRepository implements PersonnelRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByUser(userId: string) {
    const r = await this.prisma.staffProfile.findUnique({ where: { userId } });
    return r ? toRecord(r) : null;
  }

  async findByUsers(userIds: string[], etablissementId: string) {
    if (userIds.length === 0) return [];
    return (await this.prisma.staffProfile.findMany({ where: { userId: { in: userIds }, etablissementId } })).map(toRecord);
  }

  async list(etablissementId: string, limit: number, offset: number) {
    return (await this.prisma.staffProfile.findMany({ where: { etablissementId }, orderBy: { updatedAt: 'desc' }, take: limit, skip: offset })).map(toRecord);
  }

  async upsert(etablissementId: string, userId: string, input: StaffProfileInput, by: string) {
    const data = {
      ...(input.jobTitle !== undefined ? { jobTitle: input.jobTitle } : {}),
      ...(input.alertEmail !== undefined ? { alertEmail: input.alertEmail } : {}),
      ...(input.phone !== undefined ? { phone: input.phone } : {}),
      ...(input.channels !== undefined ? { channels: input.channels } : {}),
      ...(input.alertsEnabled !== undefined ? { alertsEnabled: input.alertsEnabled } : {}),
      updatedBy: by,
    };
    return toRecord(await this.prisma.staffProfile.upsert({ where: { userId }, create: { etablissementId, userId, ...data }, update: data }));
  }
}
