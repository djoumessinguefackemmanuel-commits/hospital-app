import { z } from 'zod';

const code = z.string().regex(/^[A-Z_]+$/).max(50);

export const createAdmissionDto = z.object({
  patientId: z.string().uuid(),
  reason: code,
  priority: z.enum(['NORMAL', 'URGENT', 'VITAL']).default('NORMAL'),
  appointmentId: z.string().uuid().optional(),
  documentsProvided: z.array(code).max(20).default([]),
  note: z.string().trim().max(500).optional(),
});
export const orientDto = z.object({
  destination: code,
  /** Pièces apportées depuis l'enregistrement : complète la liste déjà fournie. */
  documentsProvided: z.array(code).max(20).default([]),
  note: z.string().trim().max(500).optional(),
});
export const callDto = z.object({ location: z.string().trim().min(1).max(60) });
export const cancelDto = z.object({ reason: z.string().trim().min(3).max(300) });
export const admissionIdParamsDto = z.object({ id: z.string().uuid() });
export const queueQueryDto = z.object({ destination: code.optional(), limit: z.coerce.number().int().min(1).max(200).default(100) });
export const listAdmissionsQueryDto = z.object({
  patientId: z.string().uuid().optional(),
  status: z.enum(['WAITING', 'ORIENTED', 'COMPLETED', 'CANCELLED']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateAdmissionDto = z.infer<typeof createAdmissionDto>;
export type CallDto = z.infer<typeof callDto>;
export type OrientDto = z.infer<typeof orientDto>;
