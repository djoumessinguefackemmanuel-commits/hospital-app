import type { EventBus } from '../../core/events/event-bus';
import type { Middlewares } from '../../core/middlewares';
import { EventTypes, type EncounterLookup, type EventPublisher, type PatientDemographics, type PatientDirectory, type SettingsReader, type UnitOfWork } from '../../shared/contracts';
import { LaboratoireController } from './controllers/laboratoire.controller';
import type { LaboratoireRepository } from './repositories/laboratoire.repository';
import { createLaboratoireRoutes } from './routes/laboratoire.routes';
import { LaboratoireService } from './services/laboratoire.service';

export interface LaboratoireModuleDeps {
  repo: LaboratoireRepository;
  uow: UnitOfWork;
  events: EventPublisher;
  bus: EventBus;
  patients: PatientDirectory;
  demographics: PatientDemographics;
  encounters: EncounterLookup;
  settings: SettingsReader;
}

export function createLaboratoireModule(deps: LaboratoireModuleDeps) {
  const service = new LaboratoireService(deps.repo, deps.uow, deps.events, deps.patients, deps.demographics, deps.encounters, deps.settings);
  deps.bus.subscribe(EventTypes.PATIENT_MERGED, (e) => service.onPatientMerged(e));
  const controller = new LaboratoireController(service);
  return { service, createRouter: (m: Middlewares) => createLaboratoireRoutes(controller, m) };
}

export { PrismaLaboratoireRepository } from './repositories/laboratoire.repository';
export { LABO_PERMISSION_CATALOG } from './catalog';
