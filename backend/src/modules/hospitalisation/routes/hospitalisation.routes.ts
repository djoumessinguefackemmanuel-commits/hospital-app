import { Router } from 'express';
import type { Request } from 'express';
import { wrap } from '../../../core/http/async-handler';
import type { Middlewares } from '../../../core/middlewares';
import type { HospitalisationController } from '../controllers/hospitalisation.controller';
import { assignDto, bedStatusDto, createBedDto, createRoomDto, createWardDto, dischargeDto, idParamsDto, listBedsQueryDto, listStaysQueryDto, pendingQueryDto, transferDto } from '../dtos/hospitalisation.dto';

export const HOSPI_PERMISSIONS = {
  BED_READ: 'HOSPI_BED_READ',
  BED_MANAGE: 'HOSPI_BED_MANAGE',
  STAY_READ: 'HOSPI_STAY_READ',
  ASSIGN: 'HOSPI_STAY_ASSIGN',
  DISCHARGE: 'HOSPI_STAY_DISCHARGE',
} as const;

export function createHospitalisationRoutes(c: HospitalisationController, m: Middlewares): Router {
  const r = Router();
  const rid = (req: Request) => req.params['id'];
  const limit = (name: string, max: number) => m.rateLimit({ name, windowSec: 60, max });
  const P = HOSPI_PERMISSIONS;

  // Structure et lits
  r.get('/wards', m.authenticate, m.authorize(P.BED_READ), m.auditLog('HOSPI_WARD_LIST'), limit('hospi-wards', 120), wrap(c.listWards));
  r.post('/wards', m.authenticate, m.authorize(P.BED_MANAGE), m.auditLog('HOSPI_WARD_CREATE'), m.validate({ body: createWardDto }), limit('hospi-ward-c', 30), wrap(c.createWard));
  r.post('/rooms', m.authenticate, m.authorize(P.BED_MANAGE), m.auditLog('HOSPI_ROOM_CREATE'), m.validate({ body: createRoomDto }), limit('hospi-room-c', 60), wrap(c.createRoom));
  r.post('/beds', m.authenticate, m.authorize(P.BED_MANAGE), m.auditLog('HOSPI_BED_CREATE'), m.validate({ body: createBedDto }), limit('hospi-bed-c', 120), wrap(c.createBed));
  r.get('/beds', m.authenticate, m.authorize(P.BED_READ), m.auditLog('HOSPI_BED_LIST'), m.validate({ query: listBedsQueryDto }), limit('hospi-beds', 240), wrap(c.listBeds));
  r.put('/beds/:id/status', m.authenticate, m.authorize(P.BED_MANAGE), m.auditLog('HOSPI_BED_STATUS', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: bedStatusDto }), limit('hospi-bed-s', 120), wrap(c.setBedStatus));
  r.get('/occupancy', m.authenticate, m.authorize(P.BED_READ), m.auditLog('HOSPI_OCCUPANCY'), limit('hospi-occ', 240), wrap(c.occupancy));

  // Séjours
  r.get('/stays/pending', m.authenticate, m.authorize(P.STAY_READ), m.auditLog('HOSPI_STAY_PENDING'), m.validate({ query: pendingQueryDto }), limit('hospi-pend', 240), wrap(c.pending));
  r.get('/stays', m.authenticate, m.authorize(P.STAY_READ), m.auditLog('HOSPI_STAY_LIST'), m.validate({ query: listStaysQueryDto }), limit('hospi-stays', 120), wrap(c.listStays));
  r.get('/stays/:id', m.authenticate, m.authorize(P.STAY_READ), m.auditLog('HOSPI_STAY_READ', { resourceId: rid }), m.validate({ params: idParamsDto }), limit('hospi-stay', 240), wrap(c.getStay));
  r.post('/stays/:id/assign', m.authenticate, m.authorize(P.ASSIGN), m.auditLog('HOSPI_STAY_ASSIGN', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: assignDto }), limit('hospi-assign', 120), wrap(c.assign));
  r.post('/stays/:id/transfer', m.authenticate, m.authorize(P.ASSIGN), m.auditLog('HOSPI_STAY_TRANSFER', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: transferDto }), limit('hospi-transfer', 60), wrap(c.transfer));
  r.post('/stays/:id/discharge', m.authenticate, m.authorize(P.DISCHARGE), m.auditLog('HOSPI_STAY_DISCHARGE', { resourceId: rid }),
    m.validate({ params: idParamsDto, body: dischargeDto }), limit('hospi-discharge', 60), wrap(c.discharge));
  return r;
}
