import { z } from 'zod';

const phone = z.string().trim().regex(/^\+?[0-9 .()-]{6,20}$/, 'Téléphone invalide');

export const profileDto = z
  .object({
    jobTitle: z.string().trim().max(100).nullable().optional(),
    alertEmail: z.string().trim().email().max(254).nullable().optional(),
    phone: phone.nullable().optional(),
    channels: z.array(z.enum(['EMAIL', 'SMS'])).min(1).max(2).optional(),
    alertsEnabled: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Au moins un champ à modifier');

export const userParamsDto = z.object({ userId: z.string().uuid() });
export const listProfilesQueryDto = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) });

export type ProfileDto = z.infer<typeof profileDto>;
