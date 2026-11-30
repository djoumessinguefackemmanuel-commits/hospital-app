import { Router } from 'express';
import type { Request } from 'express';
import { wrap } from '../../../core/http/async-handler';
import type { Middlewares } from '../../../core/middlewares';
import type { AdmissionController } from '../controllers/admission.controller';
import { admissionIdParamsDto, callDto, cancelDto, createAdmissionDto, listAdmissionsQueryDto, orientDto, queueQueryDto } from '../dtos/admission.dto';

export const ADMISSION_PERMISSIONS = {
  READ: 'ADMISSION_ADMISSION_READ',
  CREATE: 'ADMISSION_ADMISSION_CREATE',
  ORIENT: 'ADMISSION_ADMISSION_ORIENT',
  CANCEL: 'ADMISSION_ADMISSION_CANCEL',
  CALL: 'ADMISSION_ADMISSION_CALL',
  DISPLAY: 'ADMISSION_DISPLAY_READ',
  ALERT: 'ADMISSION_ALERT_RECEIVE',
} as const;

export function createAdmissionRoutes(c: AdmissionController, m: Middlewares): Router {
  const r = Router();
  const rid = (req: Request) => req.params['id'];
  const limit = (name: string, max: number) => m.rateLimit({ name, windowSec: 60, max });
  const bodyPatient = (req: Request) => (req.body as { patientId?: string } | undefined)?.patientId;
  const queryPatient = (req: Request) => (typeof req.query['patientId'] === 'string' ? req.query['patientId'] : undefined);

  r.get('/queue', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.READ), m.auditLog('ADMISSION_QUEUE'), m.validate({ query: queueQueryDto }), limit('adm-queue', 240), wrap(c.queue));
  r.get('/display', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.DISPLAY), m.auditLog('ADMISSION_DISPLAY'), limit('adm-display', 600), wrap(c.display));
  r.get('/alerts', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.ALERT), m.auditLog('ADMISSION_ALERTS'), limit('adm-alerts', 120), wrap(c.alerts));
  r.post('/:id/call', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.CALL), m.auditLog('ADMISSION_CALL', { resourceId: rid }),
    m.validate({ params: admissionIdParamsDto, body: callDto }), limit('adm-call', 120), wrap(c.call));
  r.get('/', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.READ), m.auditLog('ADMISSION_LIST', { patientId: queryPatient }), m.validate({ query: listAdmissionsQueryDto }), limit('adm-list', 120), wrap(c.list));
  r.post('/', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.CREATE), m.auditLog('ADMISSION_CREATE', { patientId: bodyPatient }), m.validate({ body: createAdmissionDto }), limit('adm-create', 60), wrap(c.admit));
  r.post('/:id/orient', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.ORIENT), m.auditLog('ADMISSION_ORIENT', { resourceId: rid }),
    m.validate({ params: admissionIdParamsDto, body: orientDto }), limit('adm-orient', 120), wrap(c.orient));
  r.post('/:id/complete', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.ORIENT), m.auditLog('ADMISSION_COMPLETE', { resourceId: rid }),
    m.validate({ params: admissionIdParamsDto }), limit('adm-complete', 120), wrap(c.complete));
  r.post('/:id/cancel', m.authenticate, m.authorize(ADMISSION_PERMISSIONS.CANCEL), m.auditLog('ADMISSION_CANCEL', { resourceId: rid }),
    m.validate({ params: admissionIdParamsDto, body: cancelDto }), limit('adm-cancel', 60), wrap(c.cancel));
  return r;
}
