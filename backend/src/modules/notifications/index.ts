import type { EventBus } from '../../core/events/event-bus';
import type { Logger } from '../../core/logger/logger';
import type { Middlewares } from '../../core/middlewares';
import { EventTypes, type ContactDirectory, type SettingsReader, type StaffDirectory } from '../../shared/contracts';
import { NotificationController } from './controllers/notification.controller';
import type { NotificationSender } from './models/notification.model';
import type { NotificationRepository } from './repositories/notification.repository';
import { createNotificationRoutes } from './routes/notification.routes';
import { LogSender } from './services/log.sender';
import { NotificationService } from './services/notification.service';

export interface NotificationsModuleDeps {
  repo: NotificationRepository;
  bus: EventBus;
  settings: SettingsReader;
  contacts: ContactDirectory;
  staff: StaffDirectory;
  logger: Logger;
  /** Canaux réels ; à défaut, un canal « journal » qui n'envoie rien. */
  senders?: NotificationSender[];
}

export function createNotificationsModule(deps: NotificationsModuleDeps) {
  const senders = deps.senders ?? [new LogSender('EMAIL', deps.logger), new LogSender('SMS', deps.logger)];
  const service = new NotificationService(deps.repo, deps.settings, deps.contacts, deps.staff, senders, deps.logger);
  deps.bus.subscribe(EventTypes.RDV_CREATED, (e) => service.onRdvCreated(e));
  deps.bus.subscribe(EventTypes.RDV_CANCELLED, (e) => service.onRdvCancelled(e));
  deps.bus.subscribe(EventTypes.RDV_ARRIVED, (e) => service.onRdvArrived(e));
  deps.bus.subscribe(EventTypes.PATIENT_CALLED, (e) => service.onPatientCalled(e));
  deps.bus.subscribe(EventTypes.ADMISSION_WAIT_EXCEEDED, (e) => service.onWaitExceeded(e));
  deps.bus.subscribe(EventTypes.EMERGENCY_DELAY_EXCEEDED, (e) => service.onEmergencyDelayExceeded(e));
  deps.bus.subscribe(EventTypes.LAB_RESULT_READY, (e) => service.onLabResultReady(e));
  deps.bus.subscribe(EventTypes.ALERT_CRITICAL, (e) => service.onCriticalAlert(e));
  deps.bus.subscribe(EventTypes.LAB_RESULT_CORRECTED, (e) => service.onLabCorrected(e));
  deps.bus.subscribe(EventTypes.ALERT_CRITICAL_UNACKNOWLEDGED, (e) => service.onCriticalUnacknowledged(e));
  deps.bus.subscribe(EventTypes.PRESCRIPTION_CREATED, (e) => service.onPrescriptionCreated(e));
  deps.bus.subscribe(EventTypes.PRESCRIPTION_REJECTED, (e) => service.onPrescriptionRejected(e));
  deps.bus.subscribe(EventTypes.PHARMACIE_COUNTERSIGN_REQUESTED, (e) => service.onCountersignRequested(e));
  deps.bus.subscribe(EventTypes.STOCK_LOW, (e) => service.onStockLow(e));
  const controller = new NotificationController(service);
  return { service, createRouter: (m: Middlewares) => createNotificationRoutes(controller, m) };
}

export { PrismaNotificationRepository } from './repositories/notification.repository';
export { NOTIF_PERMISSION_CATALOG } from './catalog';
export type { NotificationSender } from './models/notification.model';
export { createSenders, type SenderConfig } from './senders/factory';
