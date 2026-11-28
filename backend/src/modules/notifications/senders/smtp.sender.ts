import nodemailer, { type Transporter } from 'nodemailer';
import type { NotificationSender, OutgoingMessage } from '../models/notification.model';

export interface SmtpConfig {
  host: string;
  port: number;
  /** TLS implicite (port 465). Sinon STARTTLS est exigé quand le serveur le propose. */
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
  /** Refuse l'envoi en clair : STARTTLS obligatoire. Vrai par défaut hors développement. */
  requireTls?: boolean;
}

const EMAIL_RE = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+$/;

/** Envoi d'e-mails par SMTP (n'importe quel fournisseur : Mailtrap, Brevo, SES, serveur interne…). */
export class SmtpSender implements NotificationSender {
  readonly channel = 'EMAIL' as const;
  private readonly transport: Transporter;

  constructor(private readonly config: SmtpConfig) {
    this.transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: config.requireTls ?? false,
      auth: config.user ? { user: config.user, pass: config.pass ?? '' } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  async send(message: OutgoingMessage): Promise<void> {
    if (!EMAIL_RE.test(message.to)) throw new Error('Adresse e-mail invalide');
    await this.transport.sendMail({ from: this.config.from, to: message.to, subject: message.subject ?? 'Notification', text: message.body });
  }

  close(): void {
    this.transport.close();
  }
}
