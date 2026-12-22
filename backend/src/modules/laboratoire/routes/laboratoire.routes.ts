import { Router } from 'express';
import type { Request } from 'express';
import { wrap } from '../../../core/http/async-handler';
import type { Middlewares } from '../../../core/middlewares';
import type { LaboratoireController } from '../controllers/laboratoire.controller';
import { addRangeDto, analyteListQueryDto, cancelDto, correctDto, createAnalyteDto, createOrderDto, idParamsDto, instrumentDto, listQueryDto, rejectDto, resultsDto } from '../dtos/laboratoire.dto';

export const LABO_PERMISSIONS = {
  CATALOG_READ: 'LABO_CATALOG_READ',
  CATALOG_MANAGE: 'LABO_CATALOG_MANAGE',
  ORDER_CREATE: 'LABO_ORDER_CREATE',
  ORDER_READ: 'LABO_ORDER_READ',
  COLLECT: 'LABO_SAMPLE_COLLECT',
  RECEIVE: 'LABO_SAMPLE_RECEIVE',
  ENTER: 'LABO_RESULT_ENTER',
  VALIDATE: 'LABO_RESULT_VALIDATE',
  CORRECT: 'LABO_RESULT_CORRECT',
  CANCEL: 'LABO_ORDER_CANCEL',
  INSTRUMENT: 'LABO_INSTRUMENT_IMPORT',
  CRITICAL: 'LABO_CRITICAL_ACK',
} as const;

export function createLaboratoireRoutes(c: LaboratoireController, m: Middlewares): Router {
  const r = Router();
  const rid = (req: Request) => req.params['id'];
  const limit = (name: string, max: number) => m.rateLimit({ name, windowSec: 60, max });
  const P = LABO_PERMISSIONS;
  const idOnly = m.validate({ params: idParamsDto });

  r.get('/analytes', m.authenticate, m.authorize(P.CATALOG_READ), m.auditLog('LABO_ANALYTE_LIST'), m.validate({ query: analyteListQueryDto }), limit('lab-an-list', 120), wrap(c.listAnalytes));
  r.post('/analytes', m.authenticate, m.authorize(P.CATALOG_MANAGE), m.auditLog('LABO_ANALYTE_CREATE'), m.validate({ body: createAnalyteDto }), limit('lab-an-create', 60), wrap(c.createAnalyte));
  r.post('/analytes/:id/ranges', m.authenticate, m.authorize(P.CATALOG_MANAGE), m.auditLog('LABO_RANGE_ADD', { resourceId: rid }), m.validate({ params: idParamsDto, body: addRangeDto }), limit('lab-range', 60), wrap(c.addRange));
  r.post('/analytes/:id/deactivate', m.authenticate, m.authorize(P.CATALOG_MANAGE), m.auditLog('LABO_ANALYTE_DEACTIVATE', { resourceId: rid }), idOnly, limit('lab-an-off', 60), wrap(c.setActive(false)));
  r.post('/analytes/:id/activate', m.authenticate, m.authorize(P.CATALOG_MANAGE), m.auditLog('LABO_ANALYTE_ACTIVATE', { resourceId: rid }), idOnly, limit('lab-an-on', 60), wrap(c.setActive(true)));

  r.post('/orders', m.authenticate, m.authorize(P.ORDER_CREATE), m.auditLog('LABO_ORDER_CREATE'), m.validate({ body: createOrderDto }), limit('lab-create', 120), wrap(c.createOrder));
  r.get('/orders', m.authenticate, m.authorize(P.ORDER_READ), m.auditLog('LABO_ORDER_LIST'), m.validate({ query: listQueryDto }), limit('lab-list', 120), wrap(c.list));
  r.get('/orders/:id', m.authenticate, m.authorize(P.ORDER_READ), m.auditLog('LABO_ORDER_READ', { resourceId: rid }), idOnly, limit('lab-get', 240), wrap(c.get));
  r.post('/orders/:id/collect', m.authenticate, m.authorize(P.COLLECT), m.auditLog('LABO_SAMPLE_COLLECT', { resourceId: rid }), idOnly, limit('lab-collect', 120), wrap(c.collect));
  r.post('/orders/:id/receive', m.authenticate, m.authorize(P.RECEIVE), m.auditLog('LABO_SAMPLE_RECEIVE', { resourceId: rid }), idOnly, limit('lab-receive', 120), wrap(c.receive));
  r.post('/orders/:id/reject', m.authenticate, m.authorize(P.RECEIVE), m.auditLog('LABO_SAMPLE_REJECT', { resourceId: rid }), m.validate({ params: idParamsDto, body: rejectDto }), limit('lab-reject', 60), wrap(c.reject));
  r.put('/orders/:id/results', m.authenticate, m.authorize(P.ENTER), m.auditLog('LABO_RESULT_ENTER', { resourceId: rid }), m.validate({ params: idParamsDto, body: resultsDto }), limit('lab-results', 120), wrap(c.enterResults));
  r.post('/orders/:id/validate', m.authenticate, m.authorize(P.VALIDATE), m.auditLog('LABO_RESULT_VALIDATE', { resourceId: rid }), idOnly, limit('lab-validate', 60), wrap(c.validate));
  r.post('/orders/:id/cancel', m.authenticate, m.authorize(P.CANCEL), m.auditLog('LABO_ORDER_CANCEL', { resourceId: rid }), m.validate({ params: idParamsDto, body: cancelDto }), limit('lab-cancel', 60), wrap(c.cancel));
  r.post('/orders/:id/corrections', m.authenticate, m.authorize(P.CORRECT), m.auditLog('LABO_RESULT_CORRECT', { resourceId: rid }), m.validate({ params: idParamsDto, body: correctDto }), limit('lab-correct', 60), wrap(c.correct));
  r.get('/orders/:id/report', m.authenticate, m.authorize(P.ORDER_READ), m.auditLog('LABO_REPORT_DOWNLOAD', { resourceId: rid }), idOnly, limit('lab-report', 60), wrap(c.report));
  r.post('/instrument/results', m.authenticate, m.authorize(P.INSTRUMENT), m.auditLog('LABO_INSTRUMENT_IMPORT'), m.validate({ body: instrumentDto }), limit('lab-instrument', 120), wrap(c.importInstrument));
  r.get('/critical-alerts', m.authenticate, m.authorize(P.ORDER_READ), m.auditLog('LABO_CRITICAL_LIST'), limit('lab-crit-list', 240), wrap(c.criticalPending));
  r.post('/orders/:id/acknowledge-critical', m.authenticate, m.authorize(P.ORDER_READ), m.auditLog('LABO_CRITICAL_ACK', { resourceId: rid }), idOnly, limit('lab-crit-ack', 120), wrap(c.acknowledgeCritical));
  return r;
}
