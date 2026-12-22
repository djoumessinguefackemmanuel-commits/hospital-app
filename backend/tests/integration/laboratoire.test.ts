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
  const { app, notifications } = buildContainer({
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
  let desk: string, doctor: string, nurse: string, tech: string, bio: string, bio2: string, hybrid: string, nobody: string;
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
    doctor = await account('labdoc', ['LABO_ORDER_CREATE', 'LABO_ORDER_READ', 'LABO_CATALOG_READ', 'PATIENT_DOSSIER_READ']);
    nurse = await account('labnurse', ['LABO_SAMPLE_COLLECT', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    tech = await account('labtech', ['LABO_SAMPLE_RECEIVE', 'LABO_RESULT_ENTER', 'LABO_ORDER_READ', 'LABO_CATALOG_READ', 'PATIENT_DOSSIER_READ']);
    bio = await account('labbio', ['LABO_CATALOG_MANAGE', 'LABO_CATALOG_READ', 'LABO_RESULT_VALIDATE', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    bio2 = await account('labbio2', ['LABO_RESULT_VALIDATE', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    hybrid = await account('labhybrid', ['LABO_RESULT_ENTER', 'LABO_RESULT_VALIDATE', 'LABO_SAMPLE_RECEIVE', 'LABO_ORDER_READ', 'PATIENT_DOSSIER_READ']);
    nobody = await account('labnobody', []);
    patientId = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `Lab${run}`, firstName: 'Test', birthDate: '1985-03-03', confirmNotDuplicate: true })).body.data.id;
    // catalogue : K (seuils critiques par défaut du paramétrage) et un second analyte sans seuil critique
    const k = await api.post('/api/v1/laboratoire/analytes').set(bearer(bio)).send({ code: 'K', name: 'Potassium', unit: 'mmol/L', ranges: [{ low: 3.5, high: 5 }] });
    expect([201, 409]).toContain(k.status);
    expect((await api.post('/api/v1/laboratoire/analytes').set(bearer(bio)).send({ code: NA, name: 'Sodium', unit: 'mmol/L', ranges: [{ low: 135, high: 145 }] })).status).toBe(201);
  });
  afterAll(async () => {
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
});
