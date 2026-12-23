import { Router } from 'express';
import type { Request } from 'express';
import { wrap } from '../../../core/http/async-handler';
import type { Middlewares } from '../../../core/middlewares';
import type { PharmacieController } from '../controllers/pharmacie.controller';
import { createInteractionDto, createMedicamentDto, createPrescriptionDto, dispenseDto, idParamsDto, includeInactiveDto, listQueryDto, reasonDto, receiptDto } from '../dtos/pharmacie.dto';

export function createPharmacieRoutes(c: PharmacieController, m: Middlewares): Router {
  const r = Router();
  const rid = (req: Request) => req.params['id'];
  const limit = (name: string, max: number) => m.rateLimit({ name, windowSec: 60, max });
  const idOnly = m.validate({ params: idParamsDto });
  const P = (a: string) => m.authorize(`PHARMACIE_${a}`);

  r.get('/medicaments', m.authenticate, P('CATALOG_READ'), m.auditLog('PHARMA_MEDICAMENT_LIST'), m.validate({ query: includeInactiveDto }), limit('ph-med-list', 120), wrap(c.listMedicaments));
  r.post('/medicaments', m.authenticate, P('CATALOG_MANAGE'), m.auditLog('PHARMA_MEDICAMENT_CREATE'), m.validate({ body: createMedicamentDto }), limit('ph-med-create', 60), wrap(c.createMedicament));
  r.post('/medicaments/:id/deactivate', m.authenticate, P('CATALOG_MANAGE'), m.auditLog('PHARMA_MEDICAMENT_DEACTIVATE', { resourceId: rid }), idOnly, limit('ph-med-off', 60), wrap(c.setActive(false)));
  r.post('/medicaments/:id/activate', m.authenticate, P('CATALOG_MANAGE'), m.auditLog('PHARMA_MEDICAMENT_ACTIVATE', { resourceId: rid }), idOnly, limit('ph-med-on', 60), wrap(c.setActive(true)));
  r.get('/interactions', m.authenticate, P('CATALOG_READ'), m.auditLog('PHARMA_INTERACTION_LIST'), limit('ph-int-list', 120), wrap(c.listInteractions));
  r.post('/interactions', m.authenticate, P('CATALOG_MANAGE'), m.auditLog('PHARMA_INTERACTION_SET'), m.validate({ body: createInteractionDto }), limit('ph-int-set', 60), wrap(c.createInteraction));

  r.get('/stock', m.authenticate, P('STOCK_READ'), m.auditLog('PHARMA_STOCK_READ'), limit('ph-stock', 120), wrap(c.stock));
  r.get('/stock/expiring', m.authenticate, P('STOCK_READ'), m.auditLog('PHARMA_STOCK_EXPIRING'), limit('ph-expiring', 120), wrap(c.expiring));
  r.post('/stock/receipts', m.authenticate, P('STOCK_MANAGE'), m.auditLog('PHARMA_STOCK_RECEIPT'), m.validate({ body: receiptDto }), limit('ph-receipt', 120), wrap(c.receiveStock));

  r.post('/prescriptions', m.authenticate, P('PRESCRIPTION_PRESCRIBE'), m.auditLog('PHARMA_PRESCRIPTION_CREATE'), m.validate({ body: createPrescriptionDto }), limit('ph-rx-create', 120), wrap(c.prescribe));
  r.get('/prescriptions', m.authenticate, P('PRESCRIPTION_READ'), m.auditLog('PHARMA_PRESCRIPTION_LIST'), m.validate({ query: listQueryDto }), limit('ph-rx-list', 120), wrap(c.list));
  r.get('/prescriptions/:id', m.authenticate, P('PRESCRIPTION_READ'), m.auditLog('PHARMA_PRESCRIPTION_READ', { resourceId: rid }), idOnly, limit('ph-rx-get', 240), wrap(c.get));
  r.post('/prescriptions/:id/validate', m.authenticate, P('PRESCRIPTION_VALIDATE'), m.auditLog('PHARMA_PRESCRIPTION_VALIDATE', { resourceId: rid }), idOnly, limit('ph-rx-validate', 60), wrap(c.validate));
  r.post('/prescriptions/:id/reject', m.authenticate, P('PRESCRIPTION_VALIDATE'), m.auditLog('PHARMA_PRESCRIPTION_REJECT', { resourceId: rid }), m.validate({ params: idParamsDto, body: reasonDto }), limit('ph-rx-reject', 60), wrap(c.reject));
  r.post('/prescriptions/:id/cancel', m.authenticate, P('PRESCRIPTION_READ'), m.auditLog('PHARMA_PRESCRIPTION_CANCEL', { resourceId: rid }), m.validate({ params: idParamsDto, body: reasonDto }), limit('ph-rx-cancel', 60), wrap(c.cancel));
  r.post('/prescriptions/:id/dispensations', m.authenticate, P('DISPENSATION_CREATE'), m.auditLog('PHARMA_DISPENSE', { resourceId: rid }), m.validate({ params: idParamsDto, body: dispenseDto }), limit('ph-dispense', 120), wrap(c.dispense));
  r.post('/dispensations/:id/countersign', m.authenticate, P('DISPENSATION_COUNTERSIGN'), m.auditLog('PHARMA_COUNTERSIGN', { resourceId: rid }), idOnly, limit('ph-countersign', 60), wrap(c.countersign));
  return r;
}
