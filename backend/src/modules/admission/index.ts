import type { EventBus } from '../../core/events/event-bus';
import type { Middlewares } from '../../core/middlewares';
import { EventTypes, type AppointmentLookup, type EventPublisher, type PatientDirectory, type SettingsReader, type UnitOfWork } from '../../shared/contracts';
import { AdmissionController } from './controllers/admission.controller';
import type { AdmissionRepository } from './repositories/admission.repository';
import { createAdmissionRoutes } from './routes/admission.routes';
import { AdmissionService } from './services/admission.service';

export interface AdmissionModuleDeps {
  repo: AdmissionRepository;
  uow: UnitOfWork;
  events: EventPublisher;
  bus: EventBus;
  settings: SettingsReader;
  patients: PatientDirectory;
  appointments: AppointmentLookup;
}

export function createAdmissionModule(deps: AdmissionModuleDeps) {
  const service = new AdmissionService(deps.repo, deps.uow, deps.events, deps.settings, deps.patients, deps.appointments);
  deps.bus.subscribe(EventTypes.PATIENT_MERGED, (e) => service.onPatientMerged(e));
  const controller = new AdmissionController(service);
  return { service, createRouter: (m: Middlewares) => createAdmissionRoutes(controller, m) };
}

export { PrismaAdmissionRepository } from './repositories/admission.repository';
export { ADMISSION_PERMISSION_CATALOG } from './catalog';
