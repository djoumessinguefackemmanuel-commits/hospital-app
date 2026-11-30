import { Router } from 'express';
import { wrap } from '../../../core/http/async-handler';
import type { Middlewares } from '../../../core/middlewares';
import type { PersonnelController } from '../controllers/personnel.controller';
import { listProfilesQueryDto, profileDto, userParamsDto } from '../dtos/personnel.dto';

export const PERSONNEL_PERMISSIONS = { READ: 'RH_PROFIL_READ', UPDATE: 'RH_PROFIL_UPDATE', SELF: 'RH_PROFIL_SELF' } as const;

export function createPersonnelRoutes(c: PersonnelController, m: Middlewares): Router {
  const r = Router();
  const uid = (req: { params: Record<string, string | undefined> }) => req.params['userId'];
  const limit = (name: string, max: number) => m.rateLimit({ name, windowSec: 60, max });

  r.get('/profiles/me', m.authenticate, m.authorize(PERSONNEL_PERMISSIONS.SELF), m.auditLog('PERSONNEL_PROFILE_ME'), limit('rh-me', 60), wrap(c.me));
  r.put('/profiles/me', m.authenticate, m.authorize(PERSONNEL_PERMISSIONS.SELF), m.auditLog('PERSONNEL_PROFILE_UPDATE_ME'), m.validate({ body: profileDto }), limit('rh-me-up', 30), wrap(c.updateMe));
  r.get('/profiles', m.authenticate, m.authorize(PERSONNEL_PERMISSIONS.READ), m.auditLog('PERSONNEL_PROFILE_LIST'), m.validate({ query: listProfilesQueryDto }), limit('rh-list', 60), wrap(c.list));
  r.get('/profiles/:userId', m.authenticate, m.authorize(PERSONNEL_PERMISSIONS.READ), m.auditLog('PERSONNEL_PROFILE_READ', { resourceId: uid }), m.validate({ params: userParamsDto }), limit('rh-get', 120), wrap(c.get));
  r.put('/profiles/:userId', m.authenticate, m.authorize(PERSONNEL_PERMISSIONS.UPDATE), m.auditLog('PERSONNEL_PROFILE_UPDATE', { resourceId: uid }),
    m.validate({ params: userParamsDto, body: profileDto }), limit('rh-up', 60), wrap(c.update));
  return r;
}
