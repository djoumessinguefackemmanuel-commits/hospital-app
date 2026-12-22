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
const NA = `NA${run}`.toUpperCase();

maybe('API laboratoire : prélèvement, saisie, validation, valeurs critiques (PostgreSQL réel)', () => {
  const prisma = createPrisma(url ?? 'postgresql://invalide');
  const logger = createLogger('silent');
  const store = new PrismaOutboxStore(prisma);
  const bus = new EventBus(store);
  const sent: { channel: string; to: string; body: string }[] = [];
  const senders: NotificationSender[] = (['EMAIL', 'SMS'] as const).map((channel) => ({ channel, send: async (m) => void sent.push({ channel, to: m.to, body: m.body }) }));
  const { app, notifications, laboratoire } = buildContainer({
    logger, bus, uow: new PrismaUnitOfWork(prisma), cache: new MemoryCache(), audit: new PrismaAuditWriter(prisma),
    jwtSecret: 'j'.repeat(40), encryptionKey: randomBytes(32).toString('base64'), corsOrigins: [], senders, ...prismaRepositories(prisma),
  });
  const relay = new OutboxRelay(store, bus, logger);
  const api = request(app);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const drain = async () => {
    for (let i = 0; i < 6; i++) await relay.tick();
  };
  const doctorEmail = `labdoc-${run}@test.local`;
  let desk: string, doctor: string, nurse: string, tech: string, bio: string, bio2: string, hybrid: string, nobody: string, instrument: string;
  let patientId: string;
  let doctorId: string;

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
    if (label === 'labdoc') doctorId = user.id;
    return (await api.post('/api/v1/auth/login').send({ email, password: PASSWORD })).body.data.accessToken as string;
  }

  beforeAll(async () => {
    desk = await account('labdesk', ['PATIENT_DOSSIER_CREATE', 'PATIENT_DOSSIER_READ']);
    doctor = await account('labdoc', ['LABO_ORDER_CREATE', 'LABO_ORDER_READ', 'LABO_ORDER_CANCEL', 'LABO_CATALOG_READ', 'PATIENT_DOSSIER_READ']);
    nurse = await account('labnurse', ['LABO_SAMPLE_COLLECT', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    tech = await account('labtech', ['LABO_SAMPLE_RECEIVE', 'LABO_RESULT_ENTER', 'LABO_ORDER_READ', 'LABO_CATALOG_READ', 'PATIENT_DOSSIER_READ']);
    instrument = await account('labinstr', ['LABO_INSTRUMENT_IMPORT', 'LABO_RESULT_ENTER', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    bio = await account('labbio', ['LABO_CATALOG_MANAGE', 'LABO_CATALOG_READ', 'LABO_RESULT_VALIDATE', 'LABO_RESULT_CORRECT', 'LABO_CRITICAL_ACK', 'LABO_ALERT_RECEIVE', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    bio2 = await account('labbio2', ['LABO_RESULT_VALIDATE', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    hybrid = await account('labhybrid', ['LABO_RESULT_ENTER', 'LABO_RESULT_VALIDATE', 'LABO_RESULT_CORRECT', 'LABO_SAMPLE_RECEIVE', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    nobody = await account('labnobody', []);
    patientId = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `Lab${run}`, firstName: 'Test', birthDate: '1985-03-03', confirmNotDuplicate: true })).body.data.id;
    // catalogue : K (seuils critiques par défaut du paramétrage) et un second analyte sans seuil critique
    const k = await api.post('/api/v1/laboratoire/analytes').set(bearer(bio)).send({ code: 'K', name: 'Potassium', unit: 'mmol/L', ranges: [{ low: 3.5, high: 5 }] });
    expect([201, 409]).toContain(k.status);
    expect((await api.post('/api/v1/laboratoire/analytes').set(bearer(bio)).send({ code: NA, name: 'Sodium', unit: 'mmol/L', ranges: [{ low: 135, high: 145 }] })).status).toBe(201);
  });
  afterAll(async () => {
    // Ne laisse aucun événement ni envoi en attente aux suites suivantes (même base).
    await drain();
    await prisma.notification.updateMany({ where: { status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
  });

  const L = (p: string) => `/api/v1/laboratoire${p}`;
  const order = async (analytes: string[], priority = 'ROUTINE') => (await api.post(L('/orders')).set(bearer(doctor)).send({ patientId, analytes, priority })).body.data as { id: string; reference: string };
  const toReceived = async (id: string) => {
    expect((await api.post(L(`/orders/${id}/collect`)).set(bearer(nurse))).status).toBe(200);
    expect((await api.post(L(`/orders/${id}/receive`)).set(bearer(tech))).status).toBe(200);
  };
  const enter = (id: string, token: string, results: { analyte: string; value: number }[]) => api.put(L(`/orders/${id}/results`)).set(bearer(token)).send({ results });

  it('catalogue : droits, doublon, désactivation', async () => {
    expect((await api.post(L('/analytes')).set(bearer(nobody)).send({ code: 'ZZ', name: 'Test', unit: 'u' })).status).toBe(403);
    expect((await api.post(L('/analytes')).set(bearer(doctor)).send({ code: 'ZZ', name: 'Test', unit: 'u' })).status).toBe(403);
    expect((await api.post(L('/analytes')).set(bearer(bio)).send({ code: NA, name: 'Sodium', unit: 'mmol/L' })).body.code).toBe('analyte_exists');
    expect((await api.post(L('/analytes')).set(bearer(bio)).send({ code: `X${run}`.toUpperCase(), name: 'Bornes', unit: 'u', ranges: [{ low: 9, high: 1 }] })).status).toBe(400);
    const list = await api.get(L('/analytes')).set(bearer(tech));
    expect(list.body.data.map((a: { code: string }) => a.code)).toEqual(expect.arrayContaining(['K', NA]));
    const tmp = await api.post(L('/analytes')).set(bearer(bio)).send({ code: `T${run}`.toUpperCase(), name: 'Temporaire', unit: 'u' });
    expect((await api.post(L(`/analytes/${tmp.body.data.id}/ranges`)).set(bearer(bio)).send({ sex: 'F', low: 1, high: 2 })).body.data.ranges).toHaveLength(1);
    expect((await api.post(L(`/analytes/${tmp.body.data.id}/deactivate`)).set(bearer(bio))).body.data.active).toBe(false);
    expect((await api.post(L('/orders')).set(bearer(doctor)).send({ patientId, analytes: [`T${run}`.toUpperCase()] })).body.code).toBe('analyte_unknown');
  });

  it('prescription : droits, patient et analyses vérifiés, référence', async () => {
    expect((await api.post(L('/orders')).set(bearer(nurse)).send({ patientId, analytes: ['K'] })).status).toBe(403);
    expect((await api.post(L('/orders')).set(bearer(doctor)).send({ patientId: randomUUID(), analytes: ['K'] })).status).toBe(404);
    expect((await api.post(L('/orders')).set(bearer(doctor)).send({ patientId, analytes: ['INCONNU'] })).body.code).toBe('analyte_unknown');
    const o = await order(['K', NA], 'URGENT');
    expect(o.reference).toMatch(/^LAB-\d{4}-\d{6}$/);
    expect((await api.get(L(`/orders/${randomUUID()}`)).set(bearer(doctor))).status).toBe(404);
  });

  it('parcours complet : rejet puis nouveau prélèvement, valeur critique, séparation des tâches, publication', async () => {
    const { id, reference } = await order(['K', NA]);
    expect((await enter(id, tech, [{ analyte: 'K', value: 4 }])).body.code).toBe('order_not_analysable'); // pas encore prélevé
    expect((await api.post(L(`/orders/${id}/receive`)).set(bearer(tech))).body.code).toBe('order_not_receivable');

    const c1 = await api.post(L(`/orders/${id}/collect`)).set(bearer(nurse));
    expect(c1.body.data).toMatchObject({ status: 'COLLECTED', sampleBarcode: `${reference}-1` });
    expect((await api.post(L(`/orders/${id}/collect`)).set(bearer(nurse))).body.code).toBe('order_not_collectable');
    expect((await api.post(L(`/orders/${id}/reject`)).set(bearer(tech)).send({ reason: 'ab' })).status).toBe(400);
    expect((await api.post(L(`/orders/${id}/reject`)).set(bearer(tech)).send({ reason: 'Tube hémolysé' })).body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Tube hémolysé' });
    const c2 = await api.post(L(`/orders/${id}/collect`)).set(bearer(nurse));
    expect(c2.body.data).toMatchObject({ status: 'COLLECTED', sampleBarcode: `${reference}-2`, rejectionReason: null });
    expect((await api.post(L(`/orders/${id}/receive`)).set(bearer(tech))).body.data.status).toBe('RECEIVED');

    // saisie partielle d'une valeur critique : alerte immédiate du prescripteur, statut « en analyse »
    expect((await enter(id, nobody, [{ analyte: 'K', value: 7.2 }])).status).toBe(403);
    expect((await enter(id, tech, [{ analyte: 'AUTRE', value: 1 }])).body.code).toBe('analyte_not_in_order');
    const partial = await enter(id, tech, [{ analyte: 'K', value: 7.2 }]);
    expect(partial.status).toBe(200);
    expect(partial.body.data.status).toBe('IN_ANALYSIS');
    expect(partial.body.data.items.find((i: { analyteCode: string }) => i.analyteCode === 'K')).toMatchObject({ value: 7.2, flag: 'CRITICAL_HIGH' });
    await drain();
    await notifications.dispatchDue(new Date());
    const critical = sent.filter((s) => s.to === doctorEmail && s.body.includes(reference) && s.body.includes('critique'));
    expect(critical).toHaveLength(1);
    expect(critical[0]!.body).not.toContain('7.2'); // aucune donnée médicale dans le message

    // le prescripteur ne voit pas les valeurs avant validation ; le laboratoire les voit
    const hidden = await api.get(L(`/orders/${id}`)).set(bearer(doctor));
    expect(hidden.body.data.items.every((i: { value: unknown; flag: unknown }) => i.value === null && i.flag === null)).toBe(true);
    expect((await api.get(L(`/orders/${id}`)).set(bearer(tech))).body.data.items.find((i: { analyteCode: string }) => i.analyteCode === 'K').value).toBe(7.2);

    // correction avant validation (pas de seconde alerte), puis complétion
    expect((await api.post(L(`/orders/${id}/validate`)).set(bearer(bio))).body.code).toBe('order_not_validable');
    const done = await enter(id, tech, [{ analyte: 'K', value: 6.8 }, { analyte: NA, value: 128 }]);
    expect(done.body.data.status).toBe('RESULTED');
    expect(done.body.data.items.map((i: { flag: string }) => i.flag).sort()).toEqual(['CRITICAL_HIGH', 'LOW']);
    await drain();
    await notifications.dispatchDue(new Date());
    expect(sent.filter((s) => s.to === doctorEmail && s.body.includes(reference) && s.body.includes('critique'))).toHaveLength(1);

    // séparation des tâches
    expect((await api.post(L(`/orders/${id}/validate`)).set(bearer(tech))).status).toBe(403);
    // le hybride n'a rien saisi sur cette demande : il pourrait valider ; on lui fait saisir une correction pour provoquer la violation
    expect((await enter(id, hybrid, [{ analyte: NA, value: 129 }])).status).toBe(200);
    const sod = await api.post(L(`/orders/${id}/validate`)).set(bearer(hybrid));
    expect(sod.status).toBe(403);
    expect(sod.body.code).toBe('sod_violation');

    const ok = await api.post(L(`/orders/${id}/validate`)).set(bearer(bio));
    expect(ok.body.data).toMatchObject({ status: 'VALIDATED', autoValidated: false });
    expect((await api.post(L(`/orders/${id}/validate`)).set(bearer(bio2))).body.code).toBe('order_not_validable');
    expect((await enter(id, tech, [{ analyte: NA, value: 140 }])).body.code).toBe('order_not_analysable');

    // publication : le prescripteur est prévenu (sans valeur) et voit désormais les résultats
    await drain();
    const ready = await prisma.notification.findMany({ where: { subjectId: id, template: 'labo.result_ready' } });
    expect(ready.length).toBeGreaterThan(0);
    expect(ready.every((n) => n.recipient === doctorEmail || n.channel === 'SMS')).toBe(true);
    const visible = await api.get(L(`/orders/${id}`)).set(bearer(doctor));
    expect(visible.body.data.items.find((i: { analyteCode: string }) => i.analyteCode === 'K')).toMatchObject({ value: 6.8, flag: 'CRITICAL_HIGH' });
    expect(doctorId).toBeDefined();
  });

  it('validations concurrentes : une seule aboutit', async () => {
    const { id } = await order([NA]);
    await toReceived(id);
    expect((await enter(id, tech, [{ analyte: NA, value: 140 }])).body.data.status).toBe('RESULTED');
    const res = await Promise.all([api.post(L(`/orders/${id}/validate`)).set(bearer(bio)), api.post(L(`/orders/${id}/validate`)).set(bearer(bio2))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.notification.count({ where: { subjectId: id, template: 'labo.result_ready', channel: 'EMAIL' } })).toBeLessThanOrEqual(1);
  });

  it('liste filtrée et dossier fusionné : les demandes suivent le dossier conservé', async () => {
    const list = await api.get(L(`/orders?patientId=${patientId}&status=VALIDATED`)).set(bearer(tech));
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThan(0);
    expect(list.body.data.every((o: { status: string }) => o.status === 'VALIDATED')).toBe(true);
    expect((await api.get(L('/orders?status=NOPE')).set(bearer(tech))).status).toBe(400);
    expect((await api.get(L('/orders')).set(bearer(nobody))).status).toBe(403);

    const other = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `LabB${run}`, firstName: 'Test', birthDate: '1990-01-01', confirmNotDuplicate: true })).body.data.id as string;
    const o = (await api.post(L('/orders')).set(bearer(doctor)).send({ patientId: other, analytes: ['K'] })).body.data as { id: string };
    await bus.dispatch({ eventId: randomUUID(), type: 'patient.merged', occurredAt: new Date().toISOString(), etablissementId: (await prisma.etablissement.findFirstOrThrow({ where: { code: 'PRINCIPAL' } })).id, data: { sourceId: other, targetId: patientId } });
    expect((await prisma.labOrder.findUniqueOrThrow({ where: { id: o.id } })).patientId).toBe(patientId);
  });

  const validated = async (analyte: string, value: number, enterer = tech) => {
    const { id, reference } = await order([analyte]);
    await toReceived(id);
    expect((await enter(id, enterer, [{ analyte, value }])).body.data.status).toBe('RESULTED');
    expect((await api.post(L(`/orders/${id}/validate`)).set(bearer(bio))).body.data.status).toBe('VALIDATED');
    return { id, reference };
  };
  const binary = (res: request.Response, cb: (e: Error | null, b: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (d: Buffer) => chunks.push(d));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  };

  it('annulation : avant toute saisie seulement, droit requis', async () => {
    const { id } = await order(['K']);
    expect((await api.post(L(`/orders/${id}/cancel`)).set(bearer(nurse)).send({ reason: 'Doublon' })).status).toBe(403);
    expect((await api.post(L(`/orders/${id}/cancel`)).set(bearer(doctor)).send({ reason: 'x' })).status).toBe(400);
    expect((await api.post(L(`/orders/${id}/cancel`)).set(bearer(doctor)).send({ reason: 'Prescrit par erreur' })).body.data).toMatchObject({ status: 'CANCELLED', cancelReason: 'Prescrit par erreur' });
    expect((await api.post(L(`/orders/${id}/cancel`)).set(bearer(doctor)).send({ reason: 'Encore' })).body.code).toBe('order_not_cancellable');
    expect((await api.post(L(`/orders/${id}/collect`)).set(bearer(nurse))).body.code).toBe('order_not_collectable');
    const started = await order([NA]);
    await toReceived(started.id);
    await enter(started.id, tech, [{ analyte: NA, value: 140 }]);
    expect((await api.post(L(`/orders/${started.id}/cancel`)).set(bearer(doctor)).send({ reason: 'Trop tard' })).body.code).toBe('order_not_cancellable');
  });

  it('rattachement à un contexte de soins : vérifié et filtrable', async () => {
    const etab = await prisma.etablissement.findFirstOrThrow({ where: { code: 'PRINCIPAL' } });
    const visit = await prisma.visit.create({ data: { etablissementId: etab.id, reference: `URG-T-${run}`, patientId, complaint: 'Test', createdBy: doctorId } });
    const ok = await api.post(L('/orders')).set(bearer(doctor)).send({ patientId, analytes: ['K'], source: { type: 'EMERGENCY', id: visit.id } });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ sourceType: 'EMERGENCY', sourceId: visit.id });
    const other = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `LabC${run}`, firstName: 'Test', birthDate: '1970-01-01', confirmNotDuplicate: true })).body.data.id as string;
    expect((await api.post(L('/orders')).set(bearer(doctor)).send({ patientId: other, analytes: ['K'], source: { type: 'EMERGENCY', id: visit.id } })).body.code).toBe('encounter_mismatch');
    expect((await api.post(L('/orders')).set(bearer(doctor)).send({ patientId, analytes: ['K'], source: { type: 'STAY', id: randomUUID() } })).body.code).toBe('encounter_mismatch');
    const list = await api.get(L(`/orders?sourceType=EMERGENCY&sourceId=${visit.id}`)).set(bearer(tech));
    expect(list.body.data.map((o: { id: string }) => o.id)).toEqual([ok.body.data.id]);
  });

  it('automate : import par code-barres, lignes en erreur isolées, mêmes règles qu\'une saisie', async () => {
    const { id } = await order(['K', NA]);
    const barcode = (await api.post(L(`/orders/${id}/collect`)).set(bearer(nurse))).body.data.sampleBarcode as string;
    // pas encore reçu : refusé sans bloquer les autres lignes
    const early = await api.post(L('/instrument/results')).set(bearer(instrument)).send({ lines: [{ barcode, analyte: 'K', value: 4 }, { barcode: 'LAB-0000-000000-9', analyte: 'K', value: 4 }] });
    expect(early.body.data).toEqual([{ barcode, status: 'ERROR', code: 'order_not_analysable' }, { barcode: 'LAB-0000-000000-9', status: 'ERROR', code: 'sample_not_found' }]);
    expect((await api.post(`/api/v1/laboratoire/orders/${id}/receive`).set(bearer(tech))).status).toBe(200);
    const res = await api.post(L('/instrument/results')).set(bearer(instrument)).send({ lines: [{ barcode, analyte: 'K', value: 6.9 }, { barcode, analyte: NA, value: 140 }] });
    expect(res.body.data).toEqual([{ barcode, status: 'OK' }]);
    const o = (await api.get(L(`/orders/${id}`)).set(bearer(tech))).body.data;
    expect(o.status).toBe('RESULTED');
    expect(o.items.find((i: { analyteCode: string }) => i.analyteCode === 'K')).toMatchObject({ flag: 'CRITICAL_HIGH' });
    expect((await api.post(L('/instrument/results')).set(bearer(tech)).send({ lines: [{ barcode, analyte: 'K', value: 4 }] })).status).toBe(403);
    expect((await api.post(L('/instrument/results')).set(bearer(instrument)).send({ lines: [] })).status).toBe(400);
  });

  it('valeur critique : liste des non accusées, accusé du prescripteur, remontée au laboratoire sans réponse', async () => {
    const { id, reference } = await order(['K']);
    await toReceived(id);
    await enter(id, tech, [{ analyte: 'K', value: 7.5 }]);
    const mine = await api.get(L('/critical-alerts')).set(bearer(doctor));
    const row = mine.body.data.find((o: { id: string }) => o.id === id);
    expect(row.items.every((i: { value: unknown }) => i.value === null)).toBe(true); // le prescripteur n'a pas les valeurs : il doit appeler le labo
    expect((await api.get(L('/critical-alerts')).set(bearer(nurse))).body.data.find((o: { id: string }) => o.id === id)).toBeUndefined();
    expect((await api.get(L('/critical-alerts')).set(bearer(bio))).body.data.find((o: { id: string }) => o.id === id).items[0].value).toBe(7.5);
    expect((await api.post(L(`/orders/${id}/acknowledge-critical`)).set(bearer(nurse))).status).toBe(403);

    // sans accusé : remontée au laboratoire une seule fois
    await prisma.labOrder.update({ where: { id }, data: { criticalAlertedAt: new Date(Date.now() - 2 * 3_600_000) } });
    expect(await laboratoire.checkCriticalAcks()).toBeGreaterThanOrEqual(1);
    expect(await laboratoire.checkCriticalAcks()).toBe(0);
    await drain();
    await notifications.dispatchDue(new Date());
    expect(sent.filter((s) => s.to === `labbio-${run}@test.local` && s.body.includes(reference) && s.body.includes('accusé'))).toHaveLength(1);

    expect((await api.post(L(`/orders/${id}/acknowledge-critical`)).set(bearer(doctor))).body.data.criticalAckAt).not.toBeNull();
    expect((await api.post(L(`/orders/${id}/acknowledge-critical`)).set(bearer(doctor))).body.code).toBe('critical_not_pending');
    expect((await api.get(L('/critical-alerts')).set(bearer(doctor))).body.data.find((o: { id: string }) => o.id === id)).toBeUndefined();
  });

  it('correction après validation : historique, séparation des tâches, nouvelle alerte si critique, prescripteur prévenu', async () => {
    const { id } = await validated(NA, 140);
    expect((await api.post(L(`/orders/${id}/corrections`)).set(bearer(tech)).send({ analyte: NA, value: 150, reason: 'Erreur de saisie' })).status).toBe(403);
    expect((await api.post(L(`/orders/${id}/corrections`)).set(bearer(bio)).send({ analyte: NA, value: 150, reason: 'abc' })).status).toBe(400);
    expect((await api.post(L(`/orders/${id}/corrections`)).set(bearer(bio)).send({ analyte: 'K', value: 4, reason: 'Pas dans la demande' })).body.code).toBe('analyte_not_in_order');
    const fixed = await api.post(L(`/orders/${id}/corrections`)).set(bearer(bio)).send({ analyte: NA, value: 150, reason: 'Erreur de saisie' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.data.items[0]).toMatchObject({ value: 150, flag: 'HIGH' });
    expect(fixed.body.data.corrections).toEqual([expect.objectContaining({ oldValue: 140, oldFlag: 'NORMAL', newValue: 150, newFlag: 'HIGH', reason: 'Erreur de saisie' })]);
    await drain();
    expect(await prisma.notification.count({ where: { subjectId: id, template: 'labo.corrected' } })).toBeGreaterThan(0);

    // l'auteur de la saisie ne corrige pas son propre résultat
    const mine = await validated(NA, 140, hybrid);
    expect((await api.post(L(`/orders/${mine.id}/corrections`)).set(bearer(hybrid)).send({ analyte: NA, value: 141, reason: 'Je corrige' })).body.code).toBe('sod_violation');

    // une correction vers une valeur critique rouvre l'alerte
    const k = await validated('K', 4);
    expect((await prisma.labOrder.findUniqueOrThrow({ where: { id: k.id } })).criticalAlertedAt).toBeNull();
    await api.post(L(`/orders/${k.id}/corrections`)).set(bearer(bio)).send({ analyte: 'K', value: 7, reason: 'Contrôle qualité' });
    expect((await prisma.labOrder.findUniqueOrThrow({ where: { id: k.id } })).criticalAlertedAt).not.toBeNull();
    expect((await api.get(L('/critical-alerts')).set(bearer(doctor))).body.data.map((o: { id: string }) => o.id)).toContain(k.id);

    // avant validation : pas de correction
    const draft = await order([NA]);
    expect((await api.post(L(`/orders/${draft.id}/corrections`)).set(bearer(bio)).send({ analyte: NA, value: 140, reason: 'Trop tôt' })).body.code).toBe('order_not_corrigible');
  });

  it('compte rendu PDF : seulement une fois validé, droit de lecture requis', async () => {
    const { id, reference } = await validated(NA, 140);
    const pdf = await api.get(L(`/orders/${id}/report`)).set(bearer(doctor)).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.headers['content-disposition']).toContain(`${reference}.pdf`);
    expect(pdf.headers['cache-control']).toBe('no-store');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.body as Buffer).length).toBeGreaterThan(1000);
    expect((await api.get(L(`/orders/${id}/report`)).set(bearer(nobody))).status).toBe(403);
    const draft = await order([NA]);
    expect((await api.get(L(`/orders/${draft.id}/report`)).set(bearer(doctor))).body.code).toBe('order_not_validated');
  });
});
