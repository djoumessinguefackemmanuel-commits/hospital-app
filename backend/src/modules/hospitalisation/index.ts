import type { EventBus } from '../../core/events/event-bus';
import type { Middlewares } from '../../core/middlewares';
import { EventTypes, type EventPublisher, type SettingsReader, type UnitOfWork } from '../../shared/contracts';
import { HospitalisationController } from './controllers/hospitalisation.controller';
import type { HospitalisationRepository } from './repositories/hospitalisation.repository';
import { createHospitalisationRoutes } from './routes/hospitalisation.routes';
import { HospitalisationService } from './services/hospitalisation.service';

export interface HospitalisationModuleDeps {
  repo: HospitalisationRepository;
  uow: UnitOfWork;
  events: EventPublisher;
  bus: EventBus;
  settings: SettingsReader;
}

export function createHospitalisationModule(deps: HospitalisationModuleDeps) {
  const service = new HospitalisationService(deps.repo, deps.uow, deps.events, deps.settings);
  deps.bus.subscribe(EventTypes.PATIENT_ORIENTED, (e) => service.onPatientOriented(e));
  deps.bus.subscribe(EventTypes.PATIENT_MERGED, (e) => service.onPatientMerged(e));
  const controller = new HospitalisationController(service);
  return { service, createRouter: (m: Middlewares) => createHospitalisationRoutes(controller, m) };
}

export { PrismaHospitalisationRepository } from './repositories/hospitalisation.repository';
export { HOSPI_PERMISSION_CATALOG } from './catalog';
