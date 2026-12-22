import { z } from 'zod';

const uuid = z.string().uuid();
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{1,20}$/, 'code : lettres, chiffres, _ (20 max)');

export const rangeDto = z
  .object({
    sex: z.enum(['M', 'F']).optional(),
    ageMinDays: z.number().int().min(0).default(0),
    ageMaxDays: z.number().int().min(0).optional(),
    low: z.number().optional(),
    high: z.number().optional(),
  })
  .refine((r) => r.low !== undefined || r.high !== undefined, { message: 'Borne basse ou haute requise', path: ['low'] })
  .refine((r) => r.low === undefined || r.high === undefined || r.low <= r.high, { message: 'La borne basse dépasse la borne haute', path: ['low'] })
  .refine((r) => r.ageMaxDays === undefined || r.ageMaxDays >= r.ageMinDays, { message: 'Tranche d\'âge incohérente', path: ['ageMaxDays'] });

export const createAnalyteDto = z.object({
  code,
  name: z.string().trim().min(2).max(120),
  unit: z.string().trim().min(1).max(30),
  ranges: z.array(rangeDto).max(30).default([]),
});
export const addRangeDto = rangeDto;

export const createOrderDto = z.object({
  patientId: uuid,
  priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).default('ROUTINE'),
  analytes: z.array(code).min(1).max(40).refine((a) => new Set(a).size === a.length, { message: 'Analyse en double' }),
  clinicalNote: z.string().trim().max(500).optional(),
  /** Contexte de soins qui motive la demande (consultation, séjour, passage aux urgences). */
  source: z.object({ type: z.enum(['CONSULTATION', 'STAY', 'EMERGENCY']), id: uuid }).optional(),
});
export const cancelDto = z.object({ reason: z.string().trim().min(3).max(300) });
export const correctDto = z.object({ analyte: code, value: z.number().finite(), reason: z.string().trim().min(5).max(300) });
export const instrumentDto = z.object({
  lines: z.array(z.object({ barcode: z.string().trim().min(3).max(60), analyte: code, value: z.number().finite(), comment: z.string().trim().max(300).optional() })).min(1).max(500),
});
export const rejectDto = z.object({ reason: z.string().trim().min(3).max(300) });
export const resultsDto = z.object({
  results: z
    .array(z.object({ analyte: code, value: z.number().finite(), comment: z.string().trim().max(300).optional() }))
    .min(1)
    .max(40)
    .refine((r) => new Set(r.map((x) => x.analyte)).size === r.length, { message: 'Analyse en double' }),
});

export const analyteListQueryDto = z.object({ includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') });
export const idParamsDto = z.object({ id: uuid });
export const listQueryDto = z.object({
  status: z.enum(['ORDERED', 'COLLECTED', 'RECEIVED', 'REJECTED', 'IN_ANALYSIS', 'RESULTED', 'VALIDATED', 'CANCELLED']).optional(),
  sourceType: z.enum(['CONSULTATION', 'STAY', 'EMERGENCY']).optional(),
  sourceId: uuid.optional(),
  priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).optional(),
  patientId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateAnalyteDto = z.infer<typeof createAnalyteDto>;
export type RangeDto = z.infer<typeof rangeDto>;
export type CreateOrderDto = z.infer<typeof createOrderDto>;
export type CorrectDto = z.infer<typeof correctDto>;
export type InstrumentDto = z.infer<typeof instrumentDto>;
export type ResultsDto = z.infer<typeof resultsDto>;
