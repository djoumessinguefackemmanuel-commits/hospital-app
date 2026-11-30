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

maybe('Admission : arrivée du rendez-vous, appel, durées cibles (PostgreSQL réel)', () => {
  const prisma = createPrisma(url ?? 'postgresql://invalide');
  const logger = createLogger('silent');
  const store = new PrismaOutboxStore(prisma);
  const bus = new EventBus(store);
  const sent: { channel: string; to: string; body: string }[] = [];
  const senders: NotificationSender[] = (['EMAIL', 'SMS'] as const).map((channel) => ({ channel, send: async (m) => void sent.push({ channel, to: m.to, body: m.body }) }));
  const { app, notifications, admission } = buildContainer({
    logger, bus, uow: new PrismaUnitOfWork(prisma), cache: new MemoryCache(), audit: new PrismaAuditWriter(prisma),
    jwtSecret: 'j'.repeat(40), encryptionKey: randomBytes(32).toString('base64'), corsOrigins: [], senders, ...prismaRepositories(prisma),
  });
  const relay = new OutboxRelay(store, bus, logger);
  const api = request(app);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const drain = async () => {
    for (let i = 0; i < 6; i++) await relay.tick();
  };
  let desk: string;
  let chief: string;
  let nobody: string;
  let patientId: string;
  let etabId: string;
  const alertEmail = `admalert-${run}@test.local`;
  const mutedEmail = `admmuted-${run}@test.local`;
  const alertPhone = '+33 6 55 44 33 22';

  async function account(label: string, permissions: string[]) {
    const etab = await prisma.etablissement.findFirstOrThrow({ where: { code: 'PRINCIPAL' } });
    etabId = etab.id;
    const role = await prisma.role.create({ data: { code: `TEST_${label}_${run}`.toUpperCase().replace(/[^A-Z_]/g, 'X'), label } });
    for (const code of permissions) {
      const perm = await prisma.permission.findUniqueOrThrow({ where: { code } });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
    }
    const email = `${label}-${run}@test.local`;
    const user = await prisma.user.create({ data: { etablissementId: etab.id, email, displayName: label, passwordHash: await hashPassword(PASSWORD) } });
    await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
    const res = await api.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    return res.body.data.accessToken as string;
  }

  beforeAll(async () => {
    desk = await account('flowdesk', ['ADMISSION_ADMISSION_READ', 'ADMISSION_ADMISSION_CREATE', 'ADMISSION_ADMISSION_CALL', 'ADMISSION_DISPLAY_READ', 'PATIENT_DOSSIER_CREATE', 'PATIENT_DOSSIER_READ']);
    chief = await account('flowchief', ['ADMISSION_ADMISSION_READ', 'ADMISSION_ADMISSION_CANCEL', 'ADMISSION_ALERT_RECEIVE']);
    nobody = await account('flownobody', []);
    // agent d'alerte : e-mail de compte par défaut, puis profil avec SMS ; un second agent a coupé ses alertes
    const alerter = await account('admalert', ['ADMISSION_ALERT_RECEIVE', 'RH_PROFIL_SELF']);
    const muted = await account('admmuted', ['ADMISSION_ALERT_RECEIVE', 'RH_PROFIL_SELF']);
    expect((await api.put('/api/v1/personnel/profiles/me').set(bearer(alerter)).send({ phone: alertPhone, channels: ['EMAIL', 'SMS'] })).status).toBe(200);
    expect((await api.put('/api/v1/personnel/profiles/me').set(bearer(muted)).send({ alertsEnabled: false })).status).toBe(200);
    const p = await api.post('/api/v1/patients').set(bearer(desk)).send({
      lastName: `Flow${run}`, firstName: 'Secret', birthDate: '1975-05-05', phone: '+33 6 11 22 33 44', email: `flow-${run}@mail.test`, confirmNotDuplicate: true,
    });
    patientId = p.body.data.id;
  });
  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
  });

  let apptId: string;
  let admissionId: string;

  it('le rendez-vous passe à « arrivé » à l\'enregistrement et ses rappels sont annulés', async () => {
    const appt = await prisma.appointment.create({
      data: { etablissementId: etabId, practitionerId: randomUUID(), patientId, startsAt: new Date(Date.now() + 30 * 60_000), endsAt: new Date(Date.now() + 50 * 60_000), createdBy: randomUUID() },
    });
    apptId = appt.id;
    await prisma.notification.create({
      data: { etablissementId: etabId, patientId, channel: 'EMAIL', template: 'rdv.reminder', subjectType: 'APPOINTMENT', subjectId: apptId, payload: {}, dedupeKey: `t:${apptId}`, scheduledFor: new Date(Date.now() + 3_600_000) },
    });
    const res = await api.post('/api/v1/admissions').set(bearer(desk)).send({ patientId, reason: 'CONSULTATION', appointmentId: apptId });
    expect(res.status).toBe(201);
    admissionId = res.body.data.id;
    await drain();
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: apptId } })).status).toBe('ARRIVED');
    expect((await prisma.notification.findFirstOrThrow({ where: { subjectId: apptId } })).status).toBe('CANCELLED');
    expect(await prisma.outboxEvent.count({ where: { eventType: 'rdv.arrived', payload: { path: ['data', 'appointmentId'], equals: apptId } } })).toBe(1);
    // un rendez-vous déjà arrivé ne peut plus servir à un second enregistrement
    await prisma.admission.update({ where: { id: admissionId }, data: { status: 'COMPLETED' } });
    const again = await api.post('/api/v1/admissions').set(bearer(desk)).send({ patientId, reason: 'CONSULTATION', appointmentId: apptId });
    expect(again.body.code).toBe('appointment_not_booked');
    await prisma.admission.update({ where: { id: admissionId }, data: { status: 'WAITING' } });
  });

  it('l\'annulation de l\'admission libère le rendez-vous', async () => {
    const res = await api.post(`/api/v1/admissions/${admissionId}/cancel`).set(bearer(chief)).send({ reason: 'Patient reparti' });
    expect(res.status).toBe(200);
    await drain();
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: apptId } })).status).toBe('BOOKED');
  });

  it('appel du patient : droit requis, SMS/e-mail immédiats, écran sans identité', async () => {
    const adm = await api.post('/api/v1/admissions').set(bearer(desk)).send({ patientId, reason: 'CONSULTATION' });
    admissionId = adm.body.data.id;
    expect((await api.post(`/api/v1/admissions/${admissionId}/call`).set(bearer(nobody)).send({ location: 'Box 3' })).status).toBe(403);
    expect((await api.post(`/api/v1/admissions/${admissionId}/call`).set(bearer(desk)).send({})).status).toBe(400);
    sent.length = 0;
    const call = await api.post(`/api/v1/admissions/${admissionId}/call`).set(bearer(desk)).send({ location: 'Box 3' });
    expect(call.status).toBe(200);
    expect(call.body.data).toMatchObject({ callCount: 1, callLocation: 'Box 3' });
    await api.post(`/api/v1/admissions/${admissionId}/call`).set(bearer(desk)).send({ location: 'Box 3' });
    await drain();
    await notifications.dispatchDue(new Date());
    const toPatient = sent.filter((s) => s.to === `flow-${run}@mail.test` || s.to === '+33 6 11 22 33 44');
    expect(toPatient.length).toBe(4); // 2 appels × 2 canaux
    expect(toPatient.every((s) => s.body.includes('Box 3'))).toBe(true);

    const display = await api.get('/api/v1/admissions/display').set(bearer(desk));
    expect(display.status).toBe(200);
    const mine = display.body.data.find((e: { called: boolean }) => e.called);
    expect(mine).toMatchObject({ location: 'Box 3', status: 'WAITING' });
    expect(JSON.stringify(display.body)).not.toMatch(new RegExp(`Flow${run}|Secret`));
    expect((await api.get('/api/v1/admissions/display').set(bearer(nobody))).status).toBe(403);
  });

  it('un patient déjà orienté ne peut plus être appelé', async () => {
    await prisma.admission.update({ where: { id: admissionId }, data: { status: 'ORIENTED' } });
    const res = await api.post(`/api/v1/admissions/${admissionId}/call`).set(bearer(desk)).send({ location: 'Box 3' });
    expect(res.body.code).toBe('admission_not_waiting');
    await prisma.admission.update({ where: { id: admissionId }, data: { status: 'WAITING' } });
  });

  it('dépassement de la durée cible : une alerte par admission, e-mail aux agents habilités', async () => {
    await prisma.admission.update({ where: { id: admissionId }, data: { arrivedAt: new Date(Date.now() - 90 * 60_000) } });
    const queue = await api.get('/api/v1/admissions/queue').set(bearer(desk));
    // la file exige ADMISSION_ADMISSION_READ : le bureau l'a
    const entry = queue.body.data.find((e: { id: string }) => e.id === admissionId);
    expect(entry).toMatchObject({ waitTargetMin: 60, overdue: true });
    expect(entry.overdueByMin).toBeGreaterThanOrEqual(29);

    sent.length = 0;
    expect(await admission.checkWaitTargets()).toBeGreaterThanOrEqual(1);
    expect(await admission.checkWaitTargets()).toBe(0); // une seule alerte par admission
    await drain();
    await notifications.dispatchDue(new Date());
    const alert = sent.find((s) => s.to === alertEmail);
    expect(alert).toBeDefined();
    expect(sent.find((s) => s.to === alertPhone && s.channel === 'SMS')).toBeDefined();
    expect(sent.some((s) => s.to === mutedEmail)).toBe(false);
    expect(alert!.body).toContain('min d\'attente');
    expect(alert!.body).not.toContain(`Flow${run}`);

    expect((await api.get('/api/v1/admissions/alerts').set(bearer(desk))).status).toBe(403);
    const alerts = await api.get('/api/v1/admissions/alerts').set(bearer(chief));
    expect(alerts.body.data.map((a: { id: string }) => a.id)).toContain(admissionId);
  });
});
