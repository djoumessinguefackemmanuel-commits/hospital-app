import { z } from 'zod';

const uuid = z.string().uuid();
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{1,20}$/, 'code : lettres, chiffres, _ (20 max)');

export const createMedicamentDto = z.object({
  code,
  name: z.string().trim().min(2).max(120),
  form: z.string().trim().min(2).max(60),
  strength: z.string().trim().max(40).optional(),
  unit: z.string().trim().min(1).max(30),
  narcotic: z.boolean().default(false),
  minStock: z.number().int().min(0).max(1_000_000).default(0),
});
export const createInteractionDto = z.object({
  medicamentA: code,
  medicamentB: code,
  level: z.enum(['CONTRAINDICATION', 'NOT_RECOMMENDED', 'PRECAUTION']),
  note: z.string().trim().max(300).optional(),
}).refine((i) => i.medicamentA !== i.medicamentB, { message: 'Deux médicaments différents requis', path: ['medicamentB'] });

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'AAAA-MM-JJ').refine((d) => !Number.isNaN(Date.parse(d)), 'date invalide');
export const receiptDto = z.object({ medicament: code, lotNumber: z.string().trim().min(1).max(40), expiryDate: isoDate, quantity: z.number().int().min(1).max(1_000_000) });

export const createPrescriptionDto = z.object({
  patientId: uuid,
  note: z.string().trim().max(500).optional(),
  source: z.object({ type: z.enum(['CONSULTATION', 'STAY', 'EMERGENCY']), id: uuid }).optional(),
  lines: z
    .array(z.object({
      medicament: code,
      dosage: z.string().trim().min(2).max(200),
      quantity: z.number().int().min(1).max(10_000),
      durationDays: z.number().int().min(1).max(365).optional(),
      instructions: z.string().trim().max(300).optional(),
    }))
    .min(1).max(30)
    .refine((l) => new Set(l.map((x) => x.medicament)).size === l.length, { message: 'Médicament en double' }),
});
export const reasonDto = z.object({ reason: z.string().trim().min(3).max(300) });
export const dispenseDto = z.object({
  idempotencyKey: z.string().trim().min(8).max(80),
  lines: z.array(z.object({ lineId: uuid, quantity: z.number().int().min(1).max(10_000) })).min(1).max(30)
    .refine((l) => new Set(l.map((x) => x.lineId)).size === l.length, { message: 'Ligne en double' }),
});

export const idParamsDto = z.object({ id: uuid });
export const includeInactiveDto = z.object({ includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') });
export const listQueryDto = z.object({
  status: z.enum(['PRESCRIBED', 'VALIDATED', 'REJECTED', 'PARTIALLY_DISPENSED', 'DISPENSED', 'CANCELLED']).optional(),
  patientId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateMedicamentDto = z.infer<typeof createMedicamentDto>;
export type CreateInteractionDto = z.infer<typeof createInteractionDto>;
export type ReceiptDto = z.infer<typeof receiptDto>;
export type CreatePrescriptionDto = z.infer<typeof createPrescriptionDto>;
export type DispenseDto = z.infer<typeof dispenseDto>;
