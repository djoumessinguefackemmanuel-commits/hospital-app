import { Router } from 'express';
import type { Request } from 'express';
import { wrap } from '../../../core/http/async-handler';
import type { Middlewares } from '../../../core/middlewares';
import type { UrgencesController } from '../controllers/urgences.controller';
import { identifyDto, idParamsDto, listQueryDto, orientDto, registerDto, takeChargeDto, triageDto } from '../dtos/urgences.dto';

export const URGENCES_PERMISSIONS = {
  CREATE: 'URGENCES_VISIT_CREATE',
  READ: 'URGENCES_VISIT_READ',
  ORIENT: 'URGENCES_VISIT_ORIENT',
  TRIAGE: 'URGENCES_TRIAGE_CREATE',
  CARE: 'URGENCES_CARE_TAKE',
} as const;

export function createUrgencesRoutes(c: UrgencesController, m: Middlewares): Router {
  const r = Router();
  const rid = (req: Request) => req.params['id'];
  const limit = (name: string, max: number) => m.rateLimit({ name, windowSec: 60, max });
  const P = URGENCES_PERMISSIONS;

  r.get('/visits/board', m.authenticate, m.authorize(P.READ), m.auditLog('URGENCES_BOARD'), limit('urg-board', 240), wrap(c.board));
  r.post('/visits', m.authenticate, m.authorize(P.CREATE), m.auditLog('URGENCES_VISIT_CREATE'), m.validate({ body: registerDto }), limit('urg-create', 120), wrap(c.register));
  r.get('/visits', m.authenticate, m.authorize(P.READ), m.auditLog('URGENCES_VISIT_LIST'), m.validate({ query: listQueryDto }), limit('urg-list', 120), wrap(c.list));
  r.get('/visits/:id', m.authenticate, m.authorize(P.READ), m.auditLog('URGENCES_VISIT_READ', { resourceId: rid }), m.validate({ params: idParamsDto }), limit('urg-get', 240), wrap(c.get));
  r.post('/visits/:id/triage', m.authenticate, m.authorize(P.TRIAGE), m.auditLog('URGENCES_TRIAGE', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: triageDto }), limit('urg-triage', 120), wrap(c.triage));
  r.post('/visits/:id/take-charge', m.authenticate, m.authorize(P.CARE), m.auditLog('URGENCES_TAKE_CHARGE', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: takeChargeDto }), limit('urg-care', 120), wrap(c.takeCharge));
  r.put('/visits/:id/identify', m.authenticate, m.authorize(P.CREATE), m.auditLog('URGENCES_IDENTIFY', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: identifyDto }), limit('urg-ident', 60), wrap(c.identify));
  r.post('/visits/:id/orient', m.authenticate, m.authorize(P.ORIENT), m.auditLog('URGENCES_ORIENT', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: orientDto }), limit('urg-orient', 60), wrap(c.orient));
  return r;
}
