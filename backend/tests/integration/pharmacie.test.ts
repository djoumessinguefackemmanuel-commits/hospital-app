import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { buildContainer, prismaRepositories } from '../../src/app';
import { PrismaAuditWriter } from '../../src/core/audit/audit';
import { MemoryCache } from '../../src/core/cache/cache';
import { PrismaUnitOfWork, createPrisma } from '../../src/core/database/prisma';
import { EventBus, OutboxRelay } from '../../src/core/events/event-bus';
import { PrismaOutboxStore } from '../../src/core/events/prisma-outbox.store';
import { createLogger } from '../../src/core/logger/logger';
import { hashPassword } from '../../src/core/security/password';
import type { NotificationSender } from '../../src/modules/notifications';

const url = process.env['TEST_DATABASE_URL'];
const maybe = url ? describe : describe.skip;
const PASSWORD = 'Tr0ub4dor&Horse-Staple';
const run = randomUUID().slice(0, 8);
const up = (p: string) => `${p}${run}`.toUpperCase();

maybe('API pharmacie : ordonnance, validation, dispensation, stupéfiants, stock (PostgreSQL réel)', () => {
  const prisma = createPrisma(url ?? 'postgresql://invalide');
  const logger = createLogger('silent');
  const store = new PrismaOutboxStore(prisma);
  const bus = new EventBus(store);
  const sent: { channel: string; to: string; body: string }[] = [];
  const senders: NotificationSender[] = (['EMAIL', 'SMS'] as const).map((channel) => ({ channel, send: async (m) => void sent.push({ channel, to: m.to, body: m.body }) }));
  const { app } = buildContainer({
    logger, bus, uow: new PrismaUnitOfWork(prisma), cache: new MemoryCache(), audit: new PrismaAuditWriter(prisma),
    jwtSecret: 'j'.repeat(40), encryptionKey: randomBytes(32).toString('base64'), corsOrigins: [], senders, ...prismaRepositories(prisma),
  });
  const relay = new OutboxRelay(store, bus, logger);
  const api = request(app);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const drain = async () => {
    for (let i = 0; i < 6; i++) await relay.tick();
  };
  const api_ = api;
  let desk: string, doc: string, hybrid: string, pharm: string, pharm2: string, prep: string, nobody: string;
  let patientId: string, docId: string, pharmId: string;
  const PARA = up('PARA'), MORPH = up('MORPH'), A = up('AA'), B = up('BB'), C = up('CC'), X = up('XX'), Y = up('YY');

  async function account(label: string, permissions: string[]) {
    const etab = await prisma.etablissement.findFirstOrThrow({ where: { code: 'PRINCIPAL' } });
    const role = await prisma.role.create({ data: { code: `TEST_${label}_${run}`.toUpperCase().replace(/[^A-Z_]/g, 'X'), label } });
    for (const code of permissions) {
      const perm = await prisma.permission.findUniqueOrThrow({ where: { code } });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
    }
    const email = `${label}-${run}@test.local`;
    const user = await prisma.user.create({ data: { etablissementId: etab.id, email, displayName: label, passwordHash: await hashPassword(PASSWORD) } });
    await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
    if (label === 'rxdoc') docId = user.id;
    if (label === 'rxpharm') pharmId = user.id;
    return (await api.post('/api/v1/auth/login').send({ email, password: PASSWORD })).body.data.accessToken as string;
  }
  const P = (p: string) => `/api/v1/pharmacie${p}`;
  const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const post = (path: string, token: string, body?: object) => api_.post(P(path)).set(bearer(token)).send(body);
  const receipt = (medicament: string, lotNumber: string, days: number, quantity: number) => post('/stock/receipts', pharm, { medicament, lotNumber, expiryDate: iso(days), quantity });
  const total = async (code: string) => (await api_.get(P('/stock')).set(bearer(pharm))).body.data.find((s: { medicament: { code: string } }) => s.medicament.code === code).total as number;
  const prescribe = async (lines: { medicament: string; quantity: number }[], pid = patientId) =>
    (await post('/prescriptions', doc, { patientId: pid, lines: lines.map((l) => ({ ...l, dosage: '1 comprimé 3 fois par jour' })) })).body.data as { id: string; reference: string; lines: { id: string; medicamentName: string }[] };
  const validated = async (lines: { medicament: string; quantity: number }[], pid = patientId) => {
    const rx = await prescribe(lines, pid);
    expect((await post(`/prescriptions/${rx.id}/validate`, pharm)).body.data.status).toBe('VALIDATED');
    return rx;
  };
  const dispense = (rxId: string, token: string, lines: { lineId: string; quantity: number }[], key = randomUUID()) => post(`/prescriptions/${rxId}/dispensations`, token, { idempotencyKey: key, lines });
  const lineOf = (rx: { lines: { id: string; medicamentName: string }[] }, name: string) => rx.lines.find((l) => l.medicamentName === name)!.id;

  beforeAll(async () => {
    desk = await account('rxdesk', ['PATIENT_DOSSIER_CREATE', 'PATIENT_DOSSIER_READ']);
    doc = await account('rxdoc', ['PHARMACIE_PRESCRIPTION_PRESCRIBE', 'PHARMACIE_PRESCRIPTION_READ', 'PHARMACIE_CATALOG_READ', 'PATIENT_DOSSIER_READ']);
    hybrid = await account('rxhybrid', ['PHARMACIE_PRESCRIPTION_PRESCRIBE', 'PHARMACIE_PRESCRIPTION_VALIDATE', 'PHARMACIE_DISPENSATION_CREATE', 'PHARMACIE_PRESCRIPTION_READ', 'PATIENT_DOSSIER_READ']);
    pharm = await account('rxpharm', ['PHARMACIE_CATALOG_READ', 'PHARMACIE_CATALOG_MANAGE', 'PHARMACIE_STOCK_READ', 'PHARMACIE_STOCK_MANAGE', 'PHARMACIE_PRESCRIPTION_READ', 'PHARMACIE_PRESCRIPTION_VALIDATE', 'PHARMACIE_DISPENSATION_CREATE', 'PHARMACIE_DISPENSATION_COUNTERSIGN', 'PHARMACIE_ALERT_RECEIVE', 'PATIENT_DOSSIER_READ']);
    pharm2 = await account('rxpharm2', ['PHARMACIE_PRESCRIPTION_READ', 'PHARMACIE_PRESCRIPTION_VALIDATE', 'PHARMACIE_DISPENSATION_CREATE', 'PHARMACIE_DISPENSATION_COUNTERSIGN', 'PATIENT_DOSSIER_READ']);
    prep = await account('rxprep', ['PHARMACIE_PRESCRIPTION_READ', 'PHARMACIE_DISPENSATION_CREATE', 'PATIENT_DOSSIER_READ']);
    nobody = await account('rxnobody', []);
    patientId = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `Rx${run}`, firstName: 'Test', birthDate: '1980-02-02', confirmNotDuplicate: true })).body.data.id;
  });
  afterAll(async () => {
    await drain();
    await prisma.notification.updateMany({ where: { status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
  });

  it('catalogue : droits, doublons, interactions dans les deux sens', async () => {
    expect((await post('/medicaments', doc, { code: PARA, name: 'Paracétamol 500', form: 'comprimé', unit: 'cp' })).status).toBe(403);
    for (const m of [{ code: PARA, name: `Paracétamol ${run}`, minStock: 5 }, { code: MORPH, name: `Morphine ${run}`, narcotic: true }, { code: A, name: `Alpha ${run}` }, { code: B, name: `Beta ${run}` }, { code: C, name: `Gamma ${run}` }, { code: X, name: `Xylo ${run}` }, { code: Y, name: `Ypsi ${run}` }]) {
      expect((await post('/medicaments', pharm, { form: 'comprimé', unit: 'cp', ...m })).status).toBe(201);
    }
    expect((await post('/medicaments', pharm, { code: PARA, name: 'Doublon', form: 'cp', unit: 'cp' })).body.code).toBe('medicament_exists');
    expect((await post('/interactions', pharm, { medicamentA: B, medicamentB: A, level: 'CONTRAINDICATION' })).status).toBe(201);
    expect((await post('/interactions', pharm, { medicamentA: A, medicamentB: C, level: 'PRECAUTION', note: 'Surveiller' })).status).toBe(201);
    expect((await post('/interactions', pharm, { medicamentA: A, medicamentB: A, level: 'PRECAUTION' })).status).toBe(400);
    expect((await api_.get(P('/medicaments')).set(bearer(doc))).body.data.map((m: { code: string }) => m.code)).toContain(PARA);
  });

  it('stock : lots, péremption, cumul', async () => {
    expect((await receipt(PARA, 'OLD', -5, 3)).body.code).toBe('lot_expired');
    expect((await receipt(PARA, 'L1', 700, 10)).status).toBe(201);
    expect((await receipt(PARA, 'L2', 300, 5)).status).toBe(201);
    expect((await receipt(PARA, 'L1', 800, 1)).body.code).toBe('lot_expiry_mismatch');
    expect((await receipt(PARA, 'L2', 300, 0)).status).toBe(400);
    expect((await receipt('INCONNU', 'L9', 300, 1)).body.code).toBe('medicament_not_found');
    expect((await post('/stock/receipts', doc, { medicament: PARA, lotNumber: 'L3', expiryDate: iso(100), quantity: 1 })).status).toBe(403);
    expect(await total(PARA)).toBe(15);
    expect((await receipt(MORPH, 'M1', 400, 10)).status).toBe(201);
    expect((await receipt(X, 'X1', 400, 10)).status).toBe(201);
    expect((await receipt(Y, 'Y1', 30, 4)).status).toBe(201);
    const exp = await api_.get(P('/stock/expiring')).set(bearer(pharm));
    expect(exp.body.data.map((l: { lotNumber: string }) => l.lotNumber)).toContain('Y1'); // 30 jours < 90 jours de préavis
    expect(exp.body.data.map((l: { lotNumber: string }) => l.lotNumber)).not.toContain('L1');
  });

  it('prescription : droits, médicaments et contexte vérifiés', async () => {
    const body = { patientId, lines: [{ medicament: PARA, dosage: '1 cp x3', quantity: 6 }] };
    expect((await post('/prescriptions', nobody, body)).status).toBe(403);
    expect((await post('/prescriptions', pharm, body)).status).toBe(403);
    expect((await post('/prescriptions', doc, { ...body, patientId: randomUUID() })).status).toBe(404);
    expect((await post('/prescriptions', doc, { patientId, lines: [{ medicament: 'NOPE', dosage: '1 cp x3', quantity: 1 }] })).body.code).toBe('medicament_not_found');
    expect((await post('/prescriptions', doc, { ...body, source: { type: 'STAY', id: randomUUID() } })).body.code).toBe('encounter_mismatch');
    expect((await post('/prescriptions', doc, { patientId, lines: [{ medicament: PARA, dosage: 'x x', quantity: 1 }, { medicament: PARA, dosage: 'x x', quantity: 1 }] })).status).toBe(400);
    const ok = await post('/prescriptions', doc, body);
    expect(ok.status).toBe(201);
    expect(ok.body.data.reference).toMatch(/^RX-\d{4}-\d{6}$/);
    expect((await api_.get(P(`/prescriptions/${ok.body.data.id}`)).set(bearer(nobody))).status).toBe(403);
    await drain();
    expect(await prisma.notification.count({ where: { subjectId: ok.body.data.id, template: 'pharma.to_validate' } })).toBeGreaterThan(0);
  });

  it('séparation des tâches : le prescripteur ne valide ni ne dispense sa propre ordonnance', async () => {
    const mine = (await post('/prescriptions', hybrid, { patientId, lines: [{ medicament: PARA, dosage: '1 cp x3', quantity: 2 }] })).body.data;
    const self = await post(`/prescriptions/${mine.id}/validate`, hybrid);
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('sod_violation');
    expect((await post(`/prescriptions/${mine.id}/reject`, hybrid, { reason: 'Refus personnel' })).body.code).toBe('sod_violation');
    expect((await post(`/prescriptions/${mine.id}/validate`, pharm)).body.data).toMatchObject({ status: 'VALIDATED', validatedBy: pharmId });
    expect((await dispense(mine.id, hybrid, [{ lineId: mine.lines[0].id, quantity: 1 }])).body.code).toBe('sod_violation'); // prescripteur
    expect((await dispense(mine.id, pharm, [{ lineId: mine.lines[0].id, quantity: 1 }])).body.code).toBe('sod_violation'); // valideur
    expect((await post(`/prescriptions/${mine.id}/validate`, pharm2)).body.code).toBe('prescription_not_validable');
  });

  it('interactions : une contre-indication bloque, une précaution avertit, y compris avec une ordonnance en cours', async () => {
    const other = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `RxI${run}`, firstName: 'Test', birthDate: '1975-05-05', confirmNotDuplicate: true })).body.data.id as string;
    const bad = await prescribe([{ medicament: A, quantity: 1 }, { medicament: B, quantity: 1 }], other);
    const refused = await post(`/prescriptions/${bad.id}/validate`, pharm);
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('blocking_interaction');
    expect((await post(`/prescriptions/${bad.id}/reject`, pharm, { reason: 'ab' })).status).toBe(400);
    expect((await post(`/prescriptions/${bad.id}/reject`, pharm, { reason: 'Association contre-indiquée' })).body.data).toMatchObject({ status: 'REJECTED', rejectReason: 'Association contre-indiquée' });
    await drain();
    expect(await prisma.notification.count({ where: { subjectId: bad.id, template: 'pharma.rejected' } })).toBeGreaterThan(0);

    const warn = await prescribe([{ medicament: A, quantity: 1 }, { medicament: C, quantity: 1 }], other);
    const v = await post(`/prescriptions/${warn.id}/validate`, pharm);
    expect(v.body.data.status).toBe('VALIDATED');
    expect(v.body.data.warnings).toEqual([expect.objectContaining({ level: 'PRECAUTION', note: 'Surveiller' })]);

    const later = await prescribe([{ medicament: B, quantity: 1 }], other); // B est contre-indiqué avec A, déjà en cours
    expect((await post(`/prescriptions/${later.id}/validate`, pharm)).body.code).toBe('blocking_interaction');
  });

  it('dispensation : premier périmé premier sorti, idempotence, reste à délivrer, alerte de stock bas', async () => {
    const rx = await validated([{ medicament: PARA, quantity: 10 }]);
    const lineId = rx.lines[0]!.id;
    expect((await dispense(rx.id, nobody, [{ lineId, quantity: 1 }])).status).toBe(403);
    expect((await dispense(rx.id, prep, [{ lineId, quantity: 11 }])).body.code).toBe('quantity_exceeds_prescription');
    expect((await dispense(rx.id, prep, [{ lineId: randomUUID(), quantity: 1 }])).body.code).toBe('line_not_in_prescription');
    const key = randomUUID();
    const first = await dispense(rx.id, prep, [{ lineId, quantity: 8 }], key);
    expect(first.status).toBe(201);
    expect(first.body.data.status).toBe('DONE');
    const lots = await prisma.stockLot.findMany({ where: { medicament: { code: PARA } }, orderBy: { lotNumber: 'asc' } });
    expect(lots.map((l) => [l.lotNumber, l.quantity])).toEqual([['L1', 7], ['L2', 0]]); // L2 (péremption proche) d'abord
    expect(first.body.data.items.map((i: { quantity: number }) => i.quantity).sort()).toEqual([3, 5]);
    const replay = await dispense(rx.id, prep, [{ lineId, quantity: 8 }], key);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await total(PARA)).toBe(7); // rien de retiré une seconde fois
    expect((await dispense(randomUUID(), prep, [{ lineId, quantity: 1 }], key)).body.code).toBe('idempotency_key_reused');
    expect((await api_.get(P(`/prescriptions/${rx.id}`)).set(bearer(prep))).body.data.status).toBe('PARTIALLY_DISPENSED');
    expect((await post(`/prescriptions/${rx.id}/cancel`, doc, { reason: 'Trop tard' })).body.code).toBe('prescription_not_cancellable');

    expect((await dispense(rx.id, prep, [{ lineId, quantity: 2 }])).status).toBe(201);
    expect((await api_.get(P(`/prescriptions/${rx.id}`)).set(bearer(prep))).body.data).toMatchObject({ status: 'DISPENSED' });
    expect((await dispense(rx.id, prep, [{ lineId, quantity: 1 }])).body.code).toBe('prescription_not_dispensable');
    // 7 → 5 : seuil (5) franchi une seule fois
    await drain();
    const med = await prisma.medicament.findFirstOrThrow({ where: { code: PARA } });
    expect(await prisma.notification.count({ where: { subjectId: med.id, template: 'pharma.stock_low', recipient: `rxpharm-${run}@test.local` } })).toBe(1);
  });

  it('stock insuffisant : rien n\'est délivré, même sur une ordonnance à plusieurs lignes', async () => {
    const rx = await validated([{ medicament: PARA, quantity: 100 }, { medicament: X, quantity: 1 }]);
    const res = await dispense(rx.id, prep, [{ lineId: lineOf(rx, `Xylo ${run}`), quantity: 1 }, { lineId: lineOf(rx, `Paracétamol ${run}`), quantity: 100 }]);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('insufficient_stock');
    expect(await total(X)).toBe(10); // la première ligne, dispensable, a été annulée avec le reste
    expect((await prisma.prescriptionLine.findMany({ where: { prescriptionId: rx.id } })).every((l) => l.quantityDispensed === 0)).toBe(true);
    expect((await api_.get(P(`/prescriptions/${rx.id}`)).set(bearer(prep))).body.data.status).toBe('VALIDATED');
  });

  it('stupéfiants : aucune sortie avant la contre-signature d\'un second pharmacien', async () => {
    const rx = await validated([{ medicament: MORPH, quantity: 4 }]);
    const lineId = rx.lines[0]!.id;
    const d = await dispense(rx.id, pharm2, [{ lineId, quantity: 4 }]);
    expect(d.body.data.status).toBe('AWAITING_COUNTERSIGN');
    expect(await total(MORPH)).toBe(10);
    await drain();
    expect(await prisma.notification.count({ where: { subjectId: d.body.data.id, template: 'pharma.countersign' } })).toBeGreaterThan(0);
    expect((await post(`/dispensations/${d.body.data.id}/countersign`, prep)).status).toBe(403); // pas le droit
    const self = await post(`/dispensations/${d.body.data.id}/countersign`, pharm2);
    expect(self.body.code).toBe('sod_violation');
    const ok = await post(`/dispensations/${d.body.data.id}/countersign`, pharm);
    expect(ok.body.data).toMatchObject({ status: 'DONE', countersignedBy: pharmId });
    expect(await total(MORPH)).toBe(6);
    expect((await api_.get(P(`/prescriptions/${rx.id}`)).set(bearer(prep))).body.data.status).toBe('DISPENSED');
    expect((await post(`/dispensations/${d.body.data.id}/countersign`, pharm)).body.code).toBe('not_awaiting_countersign');
    expect((await post(`/dispensations/${randomUUID()}/countersign`, pharm)).status).toBe(404);
  });

  it('deux dispensations simultanées sur un stock insuffisant : une seule réussit, jamais de stock négatif', async () => {
    const r1 = await validated([{ medicament: X, quantity: 6 }]);
    const r2 = await validated([{ medicament: X, quantity: 6 }]);
    const res = await Promise.all([dispense(r1.id, prep, [{ lineId: r1.lines[0]!.id, quantity: 6 }]), dispense(r2.id, pharm2, [{ lineId: r2.lines[0]!.id, quantity: 6 }])]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(['insufficient_stock', 'stock_contention']).toContain(res.find((r) => r.status === 409)!.body.code);
    expect(await total(X)).toBe(4);
  });

  it('annulation : par le prescripteur seulement, avant délivrance ; ordonnance annulée non validable', async () => {
    const rx = await prescribe([{ medicament: PARA, quantity: 1 }]);
    expect((await post(`/prescriptions/${rx.id}/cancel`, prep, { reason: 'Pas à moi' })).body.code).toBe('not_prescriber');
    expect((await post(`/prescriptions/${rx.id}/cancel`, doc, { reason: 'ab' })).status).toBe(400);
    expect((await post(`/prescriptions/${rx.id}/cancel`, doc, { reason: 'Erreur de patient' })).body.data).toMatchObject({ status: 'CANCELLED', cancelReason: 'Erreur de patient' });
    expect((await post(`/prescriptions/${rx.id}/validate`, pharm)).body.code).toBe('prescription_not_validable');
    expect((await post(`/prescriptions/${rx.id}/cancel`, doc, { reason: 'Encore' })).body.code).toBe('prescription_not_cancellable');
  });

  it('liste filtrée et fusion de dossiers', async () => {
    const list = await api_.get(P(`/prescriptions?patientId=${patientId}&status=DISPENSED`)).set(bearer(prep));
    expect(list.body.data.length).toBeGreaterThan(0);
    expect(list.body.data.every((p: { status: string }) => p.status === 'DISPENSED')).toBe(true);
    expect((await api_.get(P('/prescriptions?status=NOPE')).set(bearer(prep))).status).toBe(400);
    const other = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `RxM${run}`, firstName: 'Test', birthDate: '1990-01-01', confirmNotDuplicate: true })).body.data.id as string;
    const rx = await prescribe([{ medicament: PARA, quantity: 1 }], other);
    const etab = await prisma.etablissement.findFirstOrThrow({ where: { code: 'PRINCIPAL' } });
    await bus.dispatch({ eventId: randomUUID(), type: 'patient.merged', occurredAt: new Date().toISOString(), etablissementId: etab.id, data: { sourceId: other, targetId: patientId } });
    expect((await prisma.prescription.findUniqueOrThrow({ where: { id: rx.id } })).patientId).toBe(patientId);
    expect(docId).toBeDefined();
  });
});
