import { z } from 'zod';

const code = z.string().trim().min(1).max(30).regex(/^[A-Za-z0-9_-]+$/, 'Lettres, chiffres, - et _');
const uuid = z.string().uuid();

export const createWardDto = z.object({ code, name: z.string().trim().min(2).max(100) });
export const createRoomDto = z.object({ wardId: uuid, code });
export const createBedDto = z.object({ roomId: uuid, code });
export const bedStatusDto = z.object({ status: z.enum(['AVAILABLE', 'CLEANING', 'OUT_OF_SERVICE']) });
export const assignDto = z.object({ bedId: uuid });
export const transferDto = z.object({ bedId: uuid, reason: z.string().trim().min(3).max(300) });
export const dischargeDto = z.object({ reason: z.string().regex(/^[A-Z_]+$/).max(50), note: z.string().trim().max(500).optional() });

export const idParamsDto = z.object({ id: uuid });
export const listBedsQueryDto = z.object({
  wardId: uuid.optional(),
  status: z.enum(['AVAILABLE', 'OCCUPIED', 'CLEANING', 'OUT_OF_SERVICE']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export const listStaysQueryDto = z.object({
  status: z.enum(['PENDING_BED', 'ADMITTED', 'DISCHARGED', 'CANCELLED']).optional(),
  patientId: uuid.optional(),
  wardId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export const pendingQueryDto = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) });

export type CreateWardDto = z.infer<typeof createWardDto>;
export type CreateRoomDto = z.infer<typeof createRoomDto>;
export type CreateBedDto = z.infer<typeof createBedDto>;
export type TransferDto = z.infer<typeof transferDto>;
export type DischargeDto = z.infer<typeof dischargeDto>;
