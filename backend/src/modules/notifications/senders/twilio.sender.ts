import type { NotificationSender, OutgoingMessage } from '../models/notification.model';

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  /** Numéro expéditeur E.164 ou identifiant alphanumérique agréé. */
  from: string;
  /** Surchargeable pour les tests ou une région dédiée. */
  baseUrl?: string;
}

/** Numéro au format international E.164 : « +33 6 12 34 56 78 » → « +33612345678 ». */
export function toE164(raw: string): string {
  const cleaned = raw.replace(/[\s().-]/g, '');
  if (!/^\+[1-9]\d{6,14}$/.test(cleaned)) throw new Error('Numéro de téléphone invalide (format international attendu)');
  return cleaned;
}

/** Envoi de SMS via l'API REST Twilio. D'autres passerelles se branchent en implémentant NotificationSender. */
export class TwilioSmsSender implements NotificationSender {
  readonly channel = 'SMS' as const;

  constructor(private readonly config: TwilioConfig) {}

  async send(message: OutgoingMessage): Promise<void> {
    const to = toE164(message.to);
    const base = this.config.baseUrl ?? 'https://api.twilio.com';
    const res = await fetch(`${base}/2010-04-01/Accounts/${encodeURIComponent(this.config.accountSid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.config.accountSid}:${this.config.authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: this.config.from, Body: message.body }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // Le corps de réponse peut citer le numéro : on ne garde que le statut et le code d'erreur du fournisseur.
      const detail = (await res.json().catch(() => ({}))) as { code?: number };
      throw new Error(`Passerelle SMS : HTTP ${res.status}${detail.code ? ` (code ${detail.code})` : ''}`);
    }
  }
}
