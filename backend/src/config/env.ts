import { z } from 'zod';

/**
 * Variables d'environnement TECHNIQUES uniquement (connexions, secrets).
 * Toute valeur métier (durées, seuils, tarifs…) vit dans le module `parametrage`.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET : 32 caractères minimum'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET : 32 caractères minimum'),
  /** Clé AES-256 en base64 (32 octets). */
  DATA_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'DATA_ENCRYPTION_KEY : 32 octets en base64 attendus'),
  CORS_ORIGINS: z.string().default(''),
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(2000),
  /** Canaux de notification : `log` (par défaut, n'envoie rien) ou un fournisseur réel. */
  NOTIFY_EMAIL_DRIVER: z.enum(['log', 'smtp']).default('log'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  SMTP_REQUIRE_TLS: z.enum(['true', 'false']).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  NOTIFY_SMS_DRIVER: z.enum(['log', 'twilio']).default('log'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM: z.string().optional(),
  TWILIO_BASE_URL: z.string().url().optional(),
})
  .superRefine((e, ctx) => {
    const need = (ok: unknown, path: string, message: string) => {
      if (!ok) ctx.addIssue({ code: 'custom', path: [path], message });
    };
    if (e.NOTIFY_EMAIL_DRIVER === 'smtp') {
      need(e.SMTP_HOST, 'SMTP_HOST', 'requis avec NOTIFY_EMAIL_DRIVER=smtp');
      need(e.SMTP_FROM, 'SMTP_FROM', 'requis avec NOTIFY_EMAIL_DRIVER=smtp');
      need(!e.SMTP_USER || e.SMTP_PASSWORD, 'SMTP_PASSWORD', 'requis quand SMTP_USER est défini');
    }
    if (e.NOTIFY_SMS_DRIVER === 'twilio') {
      need(e.TWILIO_ACCOUNT_SID, 'TWILIO_ACCOUNT_SID', 'requis avec NOTIFY_SMS_DRIVER=twilio');
      need(e.TWILIO_AUTH_TOKEN, 'TWILIO_AUTH_TOKEN', 'requis avec NOTIFY_SMS_DRIVER=twilio');
      need(e.TWILIO_FROM, 'TWILIO_FROM', 'requis avec NOTIFY_SMS_DRIVER=twilio');
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')} : ${i.message}`).join('\n');
    throw new Error(`Configuration invalide :\n${issues}`);
  }
  return parsed.data;
}
