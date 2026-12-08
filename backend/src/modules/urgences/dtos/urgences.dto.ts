import { z } from 'zod';

const uuid = z.string().uuid();
const level = z.number().int().min(1).max(5);
const text = (max: number) => z.string().trim().min(2).max(max);

export const vitalsDto = z
  .object({
    pulse: z.number().int().min(0).max(300),
    systolic: z.number().int().min(0).max(300),
    diastolic: z.number().int().min(0).max(200),
    spo2: z.number().min(0).max(100),
    temperature: z.number().min(25).max(45),
    respiratoryRate: z.number().int().min(0).max(100),
    pain: z.number().int().min(0).max(10),
  })
  .partial()
  .strict();

export const registerDto = z
  .object({
    patientId: uuid.optional(),
    /** Description libre tant que le patient n'est pas identifié (ex. « Homme, environ 40 ans »). */
    provisionalIdentity: text(200).optional(),
    complaint: text(300),
    /** Arrivée vitale : déchocage immédiat, sans attendre le triage. */
    vital: z.boolean().default(false),
    location: z.string().trim().min(1).max(60).optional(),
  })
  .refine((v) => v.patientId || v.provisionalIdentity, { message: 'Patient ou identité provisoire requis', path: ['patientId'] });

export const triageDto = z.object({ level, complaint: text(300), vitals: vitalsDto.default({}), location: z.string().trim().min(1).max(60).optional() });
export const takeChargeDto = z.object({ location: z.string().trim().min(1).max(60).optional() });
export const identifyDto = z.object({ patientId: uuid });
export const orientDto = z.object({
  outcome: z.enum(['HOSPITALISATION', 'HOME', 'TRANSFER_OUT', 'DECEASED', 'LEFT_WITHOUT_CARE']),
  note: z.string().trim().max(500).optional(),
});

export const idParamsDto = z.object({ id: uuid });
export const listQueryDto = z.object({
  status: z.enum(['WAITING_TRIAGE', 'TRIAGED', 'IN_CARE', 'CLOSED']).optional(),
  patientId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type RegisterDto = z.infer<typeof registerDto>;
export type TriageDto = z.infer<typeof triageDto>;
export type OrientDto = z.infer<typeof orientDto>;
