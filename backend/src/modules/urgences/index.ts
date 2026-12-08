import type { EventBus } from '../../core/events/event-bus';
import type { Middlewares } from '../../core/middlewares';
import { EventTypes, type EventPublisher, type PatientDirectory, type SettingsReader, type UnitOfWork } from '../../shared/contracts';
import { UrgencesController } from './controllers/urgences.controller';
import type { UrgencesRepository } from './repositories/urgences.repository';
import { createUrgencesRoutes } from './routes/urgences.routes';
import { UrgencesService } from './services/urgences.service';

export interface UrgencesModuleDeps {
  repo: UrgencesRepository;
  uow: UnitOfWork;
  events: EventPublisher;
  bus: EventBus;
  patients: PatientDirectory;
  settings: SettingsReader;
}

export function createUrgencesModule(deps: UrgencesModuleDeps) {
  const service = new UrgencesService(deps.repo, deps.uow, deps.events, deps.patients, deps.settings);
  deps.bus.subscribe(EventTypes.PATIENT_MERGED, (e) => service.onPatientMerged(e));
  const controller = new UrgencesController(service);
  return { service, createRouter: (m: Middlewares) => createUrgencesRoutes(controller, m) };
}

export { PrismaUrgencesRepository } from './repositories/urgences.repository';
export { URGENCES_PERMISSION_CATALOG } from './catalog';
