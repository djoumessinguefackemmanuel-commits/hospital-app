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

maybe('API urgences : triage, délais, orientation vers l\'hospitalisation (PostgreSQL réel)', () => {
  const prisma = createPrisma(url ?? 'postgresql://invalide');
  const logger = createLogger('silent');
  const store = new PrismaOutboxStore(prisma);
  const bus = new EventBus(store);
  const sent: { channel: string; to: string; body: string }[] = [];
  const senders: NotificationSender[] = (['EMAIL', 'SMS'] as const).map((channel) => ({ channel, send: async (m) => void sent.push({ channel, to: m.to, body: m.body }) }));
  const { app, notifications, urgences } = buildContainer({
    logger, bus, uow: new PrismaUnitOfWork(prisma), cache: new MemoryCache(), audit: new PrismaAuditWriter(prisma),
    jwtSecret: 'j'.repeat(40), encryptionKey: randomBytes(32).toString('base64'), corsOrigins: [], senders, ...prismaRepositories(prisma),
  });
  const relay = new OutboxRelay(store, bus, logger);
  const api = request(app);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const drain = async () => {
    for (let i = 0; i < 6; i++) await relay.tick();
  };
  const chiefEmail = `urgchief-${run}@test.local`;
  let desk: string;
  let ioa: string;
  let doctor: string;
  let chief: string;
  let nobody: string;
  let patientId: string;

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
    return (await api.post('/api/v1/auth/login').send({ email, password: PASSWORD })).body.data.accessToken as string;
  }

  beforeAll(async () => {
    desk = await account('urgdesk', ['URGENCES_VISIT_CREATE', 'URGENCES_VISIT_READ', 'PATIENT_DOSSIER_CREATE', 'PATIENT_DOSSIER_READ']);
    ioa = await account('urgioa', ['URGENCES_TRIAGE_CREATE', 'URGENCES_VISIT_READ']);
    doctor = await account('urgdoc', ['URGENCES_VISIT_READ', 'URGENCES_CARE_TAKE', 'URGENCES_VISIT_ORIENT']);
    chief = await account('urgchief', ['URGENCES_VISIT_READ', 'URGENCES_ALERT_RECEIVE']);
    nobody = await account('urgnobody', []);
    patientId = (await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `Urg${run}`, firstName: 'Test', birthDate: '1985-03-03', confirmNotDuplicate: true })).body.data.id;
  });
  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
  });

  it('parcours vital : identité provisoire, déchocage, identification, prise en charge, demande de lit', async () => {
    const reg = await api.post('/api/v1/urgences/visits').set(bearer(desk)).send({ provisionalIdentity: `Homme inconnu ${run}`, complaint: 'Arrêt cardio-respiratoire', vital: true });
    expect(reg.status).toBe(201);
    const id = reg.body.data.id as string;
    expect(reg.body.data).toMatchObject({ status: 'TRIAGED', triageLevel: 1, location: 'DECHOCAGE', patientId: null });
    expect(reg.body.data.reference).toMatch(/^URG-\d{4}-\d{6}$/);

    expect((await api.post(`/api/v1/urgences/visits/${id}/take-charge`).set(bearer(ioa)).send({})).status).toBe(403);
    expect((await api.post(`/api/v1/urgences/visits/${id}/take-charge`).set(bearer(doctor)).send({ location: 'Déchocage 1' })).status).toBe(200);
    expect((await api.post(`/api/v1/urgences/visits/${id}/orient`).set(bearer(doctor)).send({ outcome: 'HOSPITALISATION' })).body.code).toBe('patient_unidentified');

    expect((await api.put(`/api/v1/urgences/visits/${id}/identify`).set(bearer(desk)).send({ patientId: randomUUID() })).status).toBe(404);
    expect((await api.put(`/api/v1/urgences/visits/${id}/identify`).set(bearer(desk)).send({ patientId })).status).toBe(200);
    expect((await api.put(`/api/v1/urgences/visits/${id}/identify`).set(bearer(desk)).send({ patientId })).body.code).toBe('visit_already_identified');

    const out = await api.post(`/api/v1/urgences/visits/${id}/orient`).set(bearer(doctor)).send({ outcome: 'HOSPITALISATION', note: 'Réanimation' });
    expect(out.status).toBe(200);
    await drain();
    // l'hospitalisation a ouvert une demande de lit prioritaire, clé = identifiant du passage
    expect(await prisma.stay.findUniqueOrThrow({ where: { admissionId: id } })).toMatchObject({ status: 'PENDING_BED', priority: 'VITAL', patientId });
    const detail = await api.get(`/api/v1/urgences/visits/${id}`).set(bearer(doctor));
    expect(detail.body.data).toMatchObject({ status: 'CLOSED', outcome: 'HOSPITALISATION' });
    expect(detail.body.data.triages).toHaveLength(1);
  });

  it('parcours normal : triage (re-triage possible), prise en charge unique, retour à domicile', async () => {
    const reg = await api.post('/api/v1/urgences/visits').set(bearer(desk)).send({ patientId, complaint: 'Douleur abdominale' });
    const id = reg.body.data.id as string;
    expect(reg.body.data.status).toBe('WAITING_TRIAGE');
    expect((await api.post(`/api/v1/urgences/visits/${id}/take-charge`).set(bearer(doctor)).send({})).body.code).toBe('visit_not_triaged');
    expect((await api.post(`/api/v1/urgences/visits/${id}/triage`).set(bearer(desk)).send({ level: 3, complaint: 'x y' })).status).toBe(403);
    expect((await api.post(`/api/v1/urgences/visits/${id}/triage`).set(bearer(ioa)).send({ level: 9, complaint: 'Douleur' })).status).toBe(400);
    expect((await api.post(`/api/v1/urgences/visits/${id}/triage`).set(bearer(ioa)).send({ level: 4, complaint: 'Douleur modérée', vitals: { pain: 5, pulse: 80 } })).status).toBe(200);
    const re = await api.post(`/api/v1/urgences/visits/${id}/triage`).set(bearer(ioa)).send({ level: 2, complaint: 'Aggravation', vitals: { pain: 9, pulse: 120 } });
    expect(re.body.data.triageLevel).toBe(2);

    const [a, b] = await Promise.all([
      api.post(`/api/v1/urgences/visits/${id}/take-charge`).set(bearer(doctor)).send({ location: 'Box 4' }),
      api.post(`/api/v1/urgences/visits/${id}/take-charge`).set(bearer(doctor)).send({ location: 'Box 5' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await api.post(`/api/v1/urgences/visits/${id}/triage`).set(bearer(ioa)).send({ level: 5, complaint: 'Trop tard' })).body.code).toBe('visit_not_triageable');
    expect((await api.post(`/api/v1/urgences/visits/${id}/orient`).set(bearer(doctor)).send({ outcome: 'HOME', note: 'Antalgiques' })).status).toBe(200);
    expect((await api.post(`/api/v1/urgences/visits/${id}/orient`).set(bearer(doctor)).send({ outcome: 'HOME' })).status).toBe(409);
    expect(await prisma.triage.count({ where: { visitId: id } })).toBe(2);
    expect(await prisma.stay.count({ where: { admissionId: id } })).toBe(0);
  });

  it('délais : tableau de bord sans identité, alerte unique par étape envoyée au chef de service', async () => {
    await account('urgchief2', []); // compte sans droit d'alerte : ne doit rien recevoir
    const reg = await api.post('/api/v1/urgences/visits').set(bearer(desk)).send({ patientId, complaint: `Motif secret ${run}` });
    const id = reg.body.data.id as string;
    await prisma.visit.update({ where: { id }, data: { arrivedAt: new Date(Date.now() - 40 * 60_000) } }); // attente de triage : cible 15 min

    const board = await api.get('/api/v1/urgences/visits/board').set(bearer(ioa));
    const entry = board.body.data.find((e: { id: string }) => e.id === id);
    expect(entry).toMatchObject({ status: 'WAITING_TRIAGE', targetMin: 15, overdue: true });
    expect(JSON.stringify(board.body)).not.toMatch(new RegExp(`Motif secret|Urg${run}`));
    expect((await api.get('/api/v1/urgences/visits/board').set(bearer(nobody))).status).toBe(403);

    sent.length = 0;
    expect(await urgences.checkDelays()).toBeGreaterThanOrEqual(1);
    expect(await urgences.checkDelays()).toBe(0);
    await drain();
    await notifications.dispatchDue(new Date());
    const alert = sent.find((s) => s.to === chiefEmail);
    expect(alert).toBeDefined();
    expect(alert!.body).toContain('attente de triage');
    expect(alert!.body).not.toContain(`Urg${run}`);
    expect(sent.some((s) => s.to === `urgchief2-${run}@test.local`)).toBe(false);

    // après triage, l'attente du médecin est suivie à son tour (niveau 2 : cible 10 min)
    await api.post(`/api/v1/urgences/visits/${id}/triage`).set(bearer(ioa)).send({ level: 2, complaint: 'Très douloureux' });
    await prisma.visit.update({ where: { id }, data: { triagedAt: new Date(Date.now() - 25 * 60_000) } });
    sent.length = 0;
    expect(await urgences.checkDelays()).toBeGreaterThanOrEqual(1);
    await drain();
    await notifications.dispatchDue(new Date());
    expect(sent.find((s) => s.to === `urgchief-${run}@test.local`)?.body).toContain('attente du médecin (niveau 2)');
  });

  it('validation : patient ou identité provisoire obligatoire, droits de lecture', async () => {
    expect((await api.post('/api/v1/urgences/visits').set(bearer(desk)).send({ complaint: 'Douleur' })).status).toBe(400);
    expect((await api.post('/api/v1/urgences/visits').set(bearer(nobody)).send({ patientId, complaint: 'Douleur' })).status).toBe(403);
    expect((await api.get('/api/v1/urgences/visits?status=CLOSED').set(bearer(chief))).status).toBe(200);
    expect((await api.get(`/api/v1/urgences/visits/${randomUUID()}`).set(bearer(chief))).status).toBe(404);
  });
});
