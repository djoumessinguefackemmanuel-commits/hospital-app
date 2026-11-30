import { createLogger } from './core/logger/logger';
import { createSenders } from './modules/notifications';

/**
 * Essai de bout en bout contre les VRAIS fournisseurs, à lancer à la main ou par le workflow « provider-smoke » :
 *   SMTP_HOST SMTP_PORT [SMTP_USER SMTP_PASSWORD] SMTP_FROM  + SMOKE_EMAIL_TO
 *   TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_FROM         + SMOKE_SMS_TO
 * Chaque canal n'est essayé que si ses variables sont présentes. Aucun secret n'est affiché.
 * Avec les identifiants d'essai Twilio (From=+15005550006), l'API répond 201 sans envoyer ni facturer de SMS.
 */
const env = process.env;
const mask = (v: string) => (v.includes('@') ? v.replace(/^(.).*(@.*)$/, '$1***$2') : v.replace(/.(?=.{3})/g, '*'));

async function main(): Promise<number> {
  const logger = createLogger('silent');
  const emailOn = Boolean(env['SMTP_HOST'] && env['SMOKE_EMAIL_TO']);
  const smsOn = Boolean(env['TWILIO_ACCOUNT_SID'] && env['TWILIO_AUTH_TOKEN'] && env['TWILIO_FROM'] && env['SMOKE_SMS_TO']);
  if (!emailOn && !smsOn) {
    process.stderr.write('Rien à essayer : renseigner SMTP_HOST+SMOKE_EMAIL_TO et/ou TWILIO_*+SMOKE_SMS_TO.\n');
    return 2;
  }
  const secure = env['SMTP_SECURE'] === 'true';
  const senders = createSenders(
    {
      email: emailOn
        ? { driver: 'smtp', host: env['SMTP_HOST']!, port: Number(env['SMTP_PORT'] ?? (secure ? 465 : 587)), secure, user: env['SMTP_USER'], pass: env['SMTP_PASSWORD'], from: env['SMTP_FROM'] ?? 'no-reply@localhost', requireTls: env['SMTP_REQUIRE_TLS'] !== 'false' }
        : { driver: 'log' },
      sms: smsOn ? { driver: 'twilio', accountSid: env['TWILIO_ACCOUNT_SID']!, authToken: env['TWILIO_AUTH_TOKEN']!, from: env['TWILIO_FROM']! } : { driver: 'log' },
    },
    logger,
  );
  const email = senders.find((s) => s.channel === 'EMAIL')!;
  const sms = senders.find((s) => s.channel === 'SMS')!;

  let failures = 0;
  const stamp = new Date().toISOString();
  if (emailOn) {
    try {
      await email.send({ to: env['SMOKE_EMAIL_TO']!, subject: 'HMS : essai fournisseur e-mail', body: `Message d'essai envoyé le ${stamp}. Aucune donnée de santé.` });
      process.stdout.write(`E-mail : OK (${mask(env['SMOKE_EMAIL_TO']!)})\n`);
    } catch (err) {
      failures++;
      process.stderr.write(`E-mail : ÉCHEC — ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  if (smsOn) {
    try {
      await sms.send({ to: env['SMOKE_SMS_TO']!, body: `HMS : essai fournisseur SMS (${stamp.slice(0, 16)}).` });
      process.stdout.write(`SMS : OK (${mask(env['SMOKE_SMS_TO']!)})\n`);
    } catch (err) {
      failures++;
      process.stderr.write(`SMS : ÉCHEC — ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  return failures > 0 ? 1 : 0;
}

main().then((code) => process.exit(code), (err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
