import type { Middlewares } from '../../core/middlewares';
import { PersonnelController } from './controllers/personnel.controller';
import type { PersonnelRepository } from './repositories/personnel.repository';
import { createPersonnelRoutes } from './routes/personnel.routes';
import { PersonnelService } from './services/personnel.service';

export interface PersonnelModuleDeps {
  repo: PersonnelRepository;
}

export function createPersonnelModule(deps: PersonnelModuleDeps) {
  const service = new PersonnelService(deps.repo);
  const controller = new PersonnelController(service);
  return { service, createRouter: (m: Middlewares) => createPersonnelRoutes(controller, m) };
}

export { PrismaPersonnelRepository } from './repositories/personnel.repository';
export { PERSONNEL_PERMISSION_CATALOG } from './catalog';
