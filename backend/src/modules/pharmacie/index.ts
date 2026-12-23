import type { EventBus } from '../../core/events/event-bus';
import type { Middlewares } from '../../core/middlewares';
import { EventTypes, type EncounterLookup, type EventPublisher, type PatientDirectory, type SettingsReader, type UnitOfWork } from '../../shared/contracts';
import { PharmacieController } from './controllers/pharmacie.controller';
import type { PharmacieRepository } from './repositories/pharmacie.repository';
import { createPharmacieRoutes } from './routes/pharmacie.routes';
import { PharmacieService } from './services/pharmacie.service';

export interface PharmacieModuleDeps {
  repo: PharmacieRepository;
  uow: UnitOfWork;
  events: EventPublisher;
  bus: EventBus;
  patients: PatientDirectory;
  encounters: EncounterLookup;
  settings: SettingsReader;
}

export function createPharmacieModule(deps: PharmacieModuleDeps) {
  const service = new PharmacieService(deps.repo, deps.uow, deps.events, deps.patients, deps.encounters, deps.settings);
  deps.bus.subscribe(EventTypes.PATIENT_MERGED, (e) => service.onPatientMerged(e));
  const controller = new PharmacieController(service);
  return { service, createRouter: (m: Middlewares) => createPharmacieRoutes(controller, m) };
}

export { PrismaPharmacieRepository } from './repositories/pharmacie.repository';
export { PHARMACIE_PERMISSION_CATALOG } from './catalog';
