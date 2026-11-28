import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { buildApp, prismaRepositories } from '../../src/app';
import { PrismaAuditWriter } from '../../src/core/audit/audit';
import { MemoryCache } from '../../src/core/cache/cache';
import { PrismaUnitOfWork, createPrisma } from '../../src/core/database/prisma';
import { EventBus } from '../../src/core/events/event-bus';
import { PrismaOutboxStore } from '../../src/core/events/prisma-outbox.store';
import { createLogger } from '../../src/core/logger/logger';
import { hashPassword } from '../../src/core/security/password';

const url = process.env['TEST_DATABASE_URL'];
const maybe = url ? describe : describe.skip;
const PASSWORD = 'Tr0ub4dor&Horse-Staple';
const run = randomUUID().slice(0, 8);

maybe('API admissions (PostgreSQL réel)', () => {
  const prisma = createPrisma(url ?? 'postgresql://invalide');
  const app = buildApp({
    logger: createLogger('silent'), bus: new EventBus(new PrismaOutboxStore(prisma)), uow: new PrismaUnitOfWork(prisma), cache: new MemoryCache(), audit: new PrismaAuditWriter(prisma),
    jwtSecret: 'j'.repeat(40), encryptionKey: randomBytes(32).toString('base64'), corsOrigins: [], ...prismaRepositories(prisma),
  });
  const api = request(app);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  let desk: string;
  let chief: string;
  let nobody: string;
  const patients: string[] = [];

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
    const res = await api.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    return res.body.data.accessToken as string;
  }

  beforeAll(async () => {
    desk = await account('admdesk', ['ADMISSION_ADMISSION_READ', 'ADMISSION_ADMISSION_CREATE', 'ADMISSION_ADMISSION_ORIENT', 'PATIENT_DOSSIER_CREATE', 'PATIENT_DOSSIER_READ']);
    chief = await account('admchief', ['ADMISSION_ADMISSION_READ', 'ADMISSION_ADMISSION_CANCEL']);
    nobody = await account('admnobody', []);
    for (let i = 1; i <= 6; i++) {
      const p = await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `Adm${i}${run}`, firstName: 'Test', birthDate: `19${i}0-03-03`, confirmNotDuplicate: true });
      patients.push(p.body.data.id);
    }
  });
  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
  });

  const admit = (patientId: string, extra: object = {}) => api.post('/api/v1/admissions').set(bearer(desk)).send({ patientId, reason: 'CONSULTATION', ...extra });
  let first: string;

  it('enregistre l\'arrivée : référence, pièces manquantes, droits et motif contrôlés', async () => {
    const res = await admit(patients[0]!);
    expect(res.status).toBe(201);
    expect(res.body.data.reference).toMatch(/^ADM-\d{4}-\d{6}$/);
    expect(res.body.data.missingDocuments).toEqual(['PIECE_IDENTITE']);
    first = res.body.data.id;
    expect((await api.post('/api/v1/admissions').set(bearer(nobody)).send({ patientId: patients[1], reason: 'CONSULTATION' })).status).toBe(403);
    expect((await admit(patients[1]!, { reason: 'INCONNU' })).status).toBe(422);
    expect((await admit(randomUUID())).status).toBe(404);
  });

  it('une seule admission active par patient, même sous requêtes simultanées', async () => {
    expect((await admit(patients[0]!)).status).toBe(409);
    const results = await Promise.all([admit(patients[1]!), admit(patients[1]!), admit(patients[1]!)]);
    expect(results.map((r) => r.status).filter((s) => s === 201)).toHaveLength(1);
    expect(results.map((r) => r.status).filter((s) => s === 409)).toHaveLength(2);
    expect(await prisma.admission.count({ where: { patientId: patients[1]!, status: { in: ['WAITING', 'ORIENTED'] } } })).toBe(1);
  });

  it('l\'orientation exige les pièces (sauf urgence) et une destination connue', async () => {
    const blocked = await api.post(`/api/v1/admissions/${first}/orient`).set(bearer(desk)).send({ destination: 'CONSULTATION' });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe('documents_missing');
    expect(blocked.body.missingDocuments).toEqual(['PIECE_IDENTITE']);
    expect((await api.post(`/api/v1/admissions/${first}/orient`).set(bearer(desk)).send({ destination: 'MORGUE', documentsProvided: ['PIECE_IDENTITE'] })).status).toBe(422);
    const ok = await api.post(`/api/v1/admissions/${first}/orient`).set(bearer(desk)).send({ destination: 'CONSULTATION', documentsProvided: ['PIECE_IDENTITE'] });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'ORIENTED', destination: 'CONSULTATION' });
    expect((await api.post(`/api/v1/admissions/${first}/orient`).set(bearer(desk)).send({ destination: 'CONSULTATION' })).status).toBe(409);
    const urgent = await admit(patients[2]!, { reason: 'URGENCE', priority: 'URGENT' });
    expect((await api.post(`/api/v1/admissions/${urgent.body.data.id}/orient`).set(bearer(desk)).send({ destination: 'URGENCES' })).status).toBe(200);
  });

  it('file d\'attente : vital, urgent, puis normal par ancienneté, filtrable par destination', async () => {
    const normal = await admit(patients[3]!);
    const vital = await admit(patients[4]!, { reason: 'URGENCE', priority: 'VITAL' });
    const urgent = await admit(patients[5]!, { reason: 'URGENCE', priority: 'URGENT' });
    const q = await api.get('/api/v1/admissions/queue').set(bearer(desk));
    expect(q.status).toBe(200);
    const ids: string[] = q.body.data.map((e: { id: string }) => e.id);
    expect(ids.indexOf(vital.body.data.id)).toBeLessThan(ids.indexOf(urgent.body.data.id));
    expect(ids.indexOf(urgent.body.data.id)).toBeLessThan(ids.indexOf(normal.body.data.id));
    expect(q.body.data[0]).toHaveProperty('waitingMinutes');
    const urg = await api.get('/api/v1/admissions/queue').query({ destination: 'URGENCES' }).set(bearer(desk));
    expect(urg.body.data.every((e: { destination: string }) => e.destination === 'URGENCES')).toBe(true);
    expect((await api.get('/api/v1/admissions/queue').set(bearer(nobody))).status).toBe(403);
  });

  it('check-in avec rendez-vous : trop tôt refusé, dans la fenêtre accepté', async () => {
    const etab = await prisma.etablissement.findFirstOrThrow({ where: { code: 'PRINCIPAL' } });
    const mkAppt = (patientId: string, inMinutes: number) =>
      prisma.appointment.create({
        data: { etablissementId: etab.id, practitionerId: randomUUID(), patientId, startsAt: new Date(Date.now() + inMinutes * 60_000), endsAt: new Date(Date.now() + (inMinutes + 20) * 60_000), createdBy: randomUUID() },
      });
    // les patients 0, 1 et 2 ont déjà une admission active ; on clôture le premier pour réutiliser son dossier
    await prisma.admission.updateMany({ where: { patientId: patients[0]! }, data: { status: 'COMPLETED' } });
    const late = await mkAppt(patients[0]!, 600);
    expect((await admit(patients[0]!, { appointmentId: late.id })).body.code).toBe('checkin_too_early');
    const soon = await mkAppt(patients[0]!, 30);
    const ok = await admit(patients[0]!, { appointmentId: soon.id });
    expect(ok.status).toBe(201);
    expect(ok.body.data.appointmentId).toBe(soon.id);
    expect((await admit(patients[0]!, { appointmentId: randomUUID() })).status).toBe(404);
  });

  it('clôture une admission orientée ; l\'annulation est réservée au droit dédié', async () => {
    const orient = await admit(patients[2]!);
    expect(orient.status).toBe(409); // déjà orienté plus haut, donc toujours actif
    const active = await prisma.admission.findFirstOrThrow({ where: { patientId: patients[2]!, status: 'ORIENTED' } });
    expect((await api.post(`/api/v1/admissions/${active.id}/cancel`).set(bearer(desk)).send({ reason: 'Erreur de saisie' })).status).toBe(403);
    const done = await api.post(`/api/v1/admissions/${active.id}/complete`).set(bearer(desk));
    expect(done.body.data.status).toBe('COMPLETED');
    expect((await api.post(`/api/v1/admissions/${active.id}/cancel`).set(bearer(chief)).send({ reason: 'Erreur de saisie' })).status).toBe(409);
    const waiting = await prisma.admission.findFirstOrThrow({ where: { patientId: patients[3]!, status: 'WAITING' } });
    const cancelled = await api.post(`/api/v1/admissions/${waiting.id}/cancel`).set(bearer(chief)).send({ reason: 'Patient parti sans attendre' });
    expect(cancelled.body.data).toMatchObject({ status: 'CANCELLED', cancelReason: 'Patient parti sans attendre' });
    const list = await api.get('/api/v1/admissions').query({ patientId: patients[3]!, status: 'CANCELLED' }).set(bearer(chief));
    expect(list.body.data).toHaveLength(1);
  });
});
