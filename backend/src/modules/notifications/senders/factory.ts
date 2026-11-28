import type { Logger } from '../../../core/logger/logger';
import type { NotificationSender } from '../models/notification.model';
import { LogSender } from '../services/log.sender';
import { SmtpSender, type SmtpConfig } from './smtp.sender';
import { TwilioSmsSender, type TwilioConfig } from './twilio.sender';

export interface SenderConfig {
  email: { driver: 'log' } | ({ driver: 'smtp' } & SmtpConfig);
  sms: { driver: 'log' } | ({ driver: 'twilio' } & TwilioConfig);
}

/** Construit les canaux d'envoi à partir d'une configuration simple (le module ne lit jamais process.env). */
export function createSenders(config: SenderConfig, logger: Logger): NotificationSender[] {
  const email = config.email.driver === 'smtp' ? new SmtpSender(config.email) : new LogSender('EMAIL', logger);
  const sms = config.sms.driver === 'twilio' ? new TwilioSmsSender(config.sms) : new LogSender('SMS', logger);
  return [email, sms];
}
