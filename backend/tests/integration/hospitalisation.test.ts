import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { buildApp, prismaRepositories } from '../../src/app';
import { PrismaAuditWriter } from '../../src/core/audit/audit';
import { MemoryCache } from '../../src/core/cache/cache';
import { PrismaUnitOfWork, createPrisma } from '../../src/core/database/prisma';
import { EventBus, OutboxRelay } from '../../src/core/events/event-bus';
import { PrismaOutboxStore } from '../../src/core/events/prisma-outbox.store';
import { createLogger } from '../../src/core/logger/logger';
import { hashPassword } from '../../src/core/security/password';

const url = process.env['TEST_DATABASE_URL'];
const maybe = url ? describe : describe.skip;
const PASSWORD = 'Tr0ub4dor&Horse-Staple';
const run = randomUUID().slice(0, 8);

maybe('API hospitalisation : lits, séjours, concurrence (PostgreSQL réel)', () => {
  const prisma = createPrisma(url ?? 'postgresql://invalide');
  const logger = createLogger('silent');
  const store = new PrismaOutboxStore(prisma);
  const bus = new EventBus(store);
  const app = buildApp({
    logger, bus, uow: new PrismaUnitOfWork(prisma), cache: new MemoryCache(), audit: new PrismaAuditWriter(prisma),
    jwtSecret: 'j'.repeat(40), encryptionKey: randomBytes(32).toString('base64'), corsOrigins: [], ...prismaRepositories(prisma),
  });
  const relay = new OutboxRelay(store, bus, logger);
  const api = request(app);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const drain = async () => {
    for (let i = 0; i < 6; i++) await relay.tick();
  };
  let manager: string; // gère la structure, affecte, fait sortir
  let desk: string; // accueil : crée et oriente les admissions
  let reader: string; // lecture seule
  let nobody: string;
  let wardId: string;
  const beds: string[] = [];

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

  /** Patient + admission urgente orientée vers l'hospitalisation ; retourne le séjour créé par l'événement. */
  async function hospitalise(tag: string, priority: 'NORMAL' | 'URGENT' = 'URGENT') {
    const p = await api.post('/api/v1/patients').set(bearer(desk)).send({ lastName: `Hosp${tag}${run}`, firstName: 'Test', birthDate: '1970-01-01', confirmNotDuplicate: true });
    const patientId = p.body.data.id as string;
    const adm = await api.post('/api/v1/admissions').set(bearer(desk)).send({ patientId, reason: 'URGENCE', priority });
    const o = await api.post(`/api/v1/admissions/${adm.body.data.id}/orient`).set(bearer(desk)).send({ destination: 'HOSPITALISATION' });
    expect(o.status).toBe(200);
    await drain();
    return { patientId, admissionId: adm.body.data.id as string, stay: await prisma.stay.findUniqueOrThrow({ where: { admissionId: adm.body.data.id } }) };
  }

  beforeAll(async () => {
    manager = await account('hmanager', ['HOSPI_BED_READ', 'HOSPI_BED_MANAGE', 'HOSPI_STAY_READ', 'HOSPI_STAY_ASSIGN', 'HOSPI_STAY_DISCHARGE']);
    desk = await account('hdesk', ['PATIENT_DOSSIER_CREATE', 'PATIENT_DOSSIER_READ', 'ADMISSION_ADMISSION_CREATE', 'ADMISSION_ADMISSION_READ', 'ADMISSION_ADMISSION_ORIENT']);
    reader = await account('hreader', ['HOSPI_BED_READ', 'HOSPI_STAY_READ']);
    nobody = await account('hnobody', []);
    wardId = (await api.post('/api/v1/hospitalisation/wards').set(bearer(manager)).send({ code: `MED${run}`, name: 'Médecine' })).body.data.id;
    const room = await api.post('/api/v1/hospitalisation/rooms').set(bearer(manager)).send({ wardId, code: '101' });
    for (const n of [1, 2, 3]) {
      beds.push((await api.post('/api/v1/hospitalisation/beds').set(bearer(manager)).send({ roomId: room.body.data.id, code: `L${n}-${run}` })).body.data.id);
    }
  });
  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
  });

  it('structure : droits, doublons et listes', async () => {
    expect((await api.post('/api/v1/hospitalisation/wards').set(bearer(reader)).send({ code: 'X', name: 'Xx' })).status).toBe(403);
    expect((await api.get('/api/v1/hospitalisation/beds').set(bearer(nobody))).status).toBe(403);
    expect((await api.post('/api/v1/hospitalisation/wards').set(bearer(manager)).send({ code: `MED${run}`, name: 'Doublon' })).body.code).toBe('ward_exists');
    expect((await api.post('/api/v1/hospitalisation/beds').set(bearer(manager)).send({ roomId: randomUUID(), code: 'ZZ' })).status).toBe(404);
    const list = await api.get(`/api/v1/hospitalisation/beds?wardId=${wardId}`).set(bearer(reader));
    expect(list.body.data).toHaveLength(3);
    expect(list.body.data.every((b: { status: string }) => b.status === 'AVAILABLE')).toBe(true);
  });

  it('l\'orientation vers l\'hospitalisation ouvre un séjour en attente (une seule fois, même si l\'événement est rejoué)', async () => {
    const h = await hospitalise('A');
    expect(h.stay).toMatchObject({ status: 'PENDING_BED', priority: 'URGENT', bedId: null });
    expect(h.stay.reference).toMatch(/^HOSP-\d{4}-\d{6}$/);
    // rejeu de l'événement : aucun second séjour
    const ev = await prisma.outboxEvent.findFirstOrThrow({ where: { eventType: 'patient.oriented', payload: { path: ['data', 'admissionId'], equals: h.admissionId } } });
    await bus.dispatch({ eventId: ev.id, type: 'patient.oriented', occurredAt: new Date().toISOString(), etablissementId: h.stay.etablissementId, data: (ev.payload as { data: Record<string, unknown> }).data });
    expect(await prisma.stay.count({ where: { admissionId: h.admissionId } })).toBe(1);
    const pending = await api.get('/api/v1/hospitalisation/stays/pending').set(bearer(reader));
    expect(pending.body.data.map((s: { id: string }) => s.id)).toContain(h.stay.id);
  });

  it('deux séjours se disputent un seul lit : un seul gagne, l\'autre reçoit un conflit', async () => {
    const a = await hospitalise('B');
    const b = await hospitalise('C');
    const [ra, rb] = await Promise.all([
      api.post(`/api/v1/hospitalisation/stays/${a.stay.id}/assign`).set(bearer(manager)).send({ bedId: beds[0] }),
      api.post(`/api/v1/hospitalisation/stays/${b.stay.id}/assign`).set(bearer(manager)).send({ bedId: beds[0] }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    const loser = ra.status === 409 ? ra : rb;
    expect(loser.body.code).toBe('bed_unavailable');
    expect((await prisma.bed.findUniqueOrThrow({ where: { id: beds[0]! } })).status).toBe('OCCUPIED');
    expect(await prisma.stay.count({ where: { bedId: beds[0], status: 'ADMITTED' } })).toBe(1);
    // le perdant reste en attente et prend un autre lit
    const loserStay = ra.status === 409 ? a.stay : b.stay;
    expect((await prisma.stay.findUniqueOrThrow({ where: { id: loserStay.id } })).status).toBe('PENDING_BED');
    expect((await api.post(`/api/v1/hospitalisation/stays/${loserStay.id}/assign`).set(bearer(manager)).send({ bedId: beds[1] })).status).toBe(200);
    expect((await api.post(`/api/v1/hospitalisation/stays/${loserStay.id}/assign`).set(bearer(reader)).send({ bedId: beds[2] })).status).toBe(403);
  });

  it('transfert puis sortie : lits en nettoyage, historique des mouvements, occupation', async () => {
    const stay = await prisma.stay.findFirstOrThrow({ where: { bedId: beds[1], status: 'ADMITTED' } });
    const tr = await api.post(`/api/v1/hospitalisation/stays/${stay.id}/transfer`).set(bearer(manager)).send({ bedId: beds[2], reason: 'Besoin d\'isolement' });
    expect(tr.status).toBe(200);
    expect((await prisma.bed.findUniqueOrThrow({ where: { id: beds[1]! } })).status).toBe('CLEANING');
    expect((await prisma.bed.findUniqueOrThrow({ where: { id: beds[2]! } })).status).toBe('OCCUPIED');
    expect((await api.post(`/api/v1/hospitalisation/stays/${stay.id}/transfer`).set(bearer(manager)).send({ bedId: beds[2], reason: 'Encore' })).body.code).toBe('same_bed');

    const occ = await api.get('/api/v1/hospitalisation/occupancy').set(bearer(reader));
    const w = occ.body.data.find((x: { wardId: string }) => x.wardId === wardId);
    expect(w).toMatchObject({ total: 3, occupied: 2, cleaning: 1, available: 0, outOfService: 0, occupancyRate: 67 });

    expect((await api.post(`/api/v1/hospitalisation/stays/${stay.id}/discharge`).set(bearer(manager)).send({ reason: 'INCONNU' })).body.code).toBe('invalid_discharge_reason');
    const out = await api.post(`/api/v1/hospitalisation/stays/${stay.id}/discharge`).set(bearer(manager)).send({ reason: 'HOME', note: 'Retour à domicile' });
    expect(out.status).toBe(200);
    expect((await prisma.bed.findUniqueOrThrow({ where: { id: beds[2]! } })).status).toBe('CLEANING');
    expect((await api.post(`/api/v1/hospitalisation/stays/${stay.id}/discharge`).set(bearer(manager)).send({ reason: 'HOME' })).body.code).toBe('stay_not_admitted');

    const detail = await api.get(`/api/v1/hospitalisation/stays/${stay.id}`).set(bearer(reader));
    expect(detail.body.data.movements.map((m: { type: string }) => m.type)).toEqual(['ASSIGN', 'TRANSFER', 'RELEASE']);
  });

  it('un lit en nettoyage redevient disponible ; un lit occupé ne se modifie pas à la main', async () => {
    expect((await api.put(`/api/v1/hospitalisation/beds/${beds[1]}/status`).set(bearer(manager)).send({ status: 'AVAILABLE' })).status).toBe(200);
    expect((await api.put(`/api/v1/hospitalisation/beds/${beds[0]}/status`).set(bearer(manager)).send({ status: 'OUT_OF_SERVICE' })).body.code).toBe('bed_occupied');
    expect((await api.put(`/api/v1/hospitalisation/beds/${beds[1]}/status`).set(bearer(manager)).send({ status: 'OCCUPIED' })).status).toBe(400);
    expect((await api.put(`/api/v1/hospitalisation/beds/${beds[1]}/status`).set(bearer(reader)).send({ status: 'CLEANING' })).status).toBe(403);
  });

  it('un patient déjà hospitalisé ne reçoit pas de second séjour actif', async () => {
    const h = await hospitalise('D');
    // une seconde orientation (autre admission) pour le même dossier est ignorée
    await bus.dispatch({ eventId: randomUUID(), type: 'patient.oriented', occurredAt: new Date().toISOString(), etablissementId: h.stay.etablissementId, data: { admissionId: randomUUID(), patientId: h.patientId, destination: 'HOSPITALISATION', priority: 'URGENT' } });
    expect(await prisma.stay.count({ where: { patientId: h.patientId } })).toBe(1);
  });

  it('fusion de dossiers : le doublon en attente est annulé, l\'hospitalisé conservé, l\'historique suit la cible', async () => {
    const target = await hospitalise('E');
    const source = await hospitalise('F');
    expect((await api.post(`/api/v1/hospitalisation/stays/${target.stay.id}/assign`).set(bearer(manager)).send({ bedId: beds[0] })).status).toBeLessThan(500); // lit éventuellement déjà pris : sans incidence ici
    await prisma.stay.update({ where: { id: target.stay.id }, data: { status: 'ADMITTED', bedId: beds[1] } }).catch(() => undefined);
    await bus.dispatch({ eventId: randomUUID(), type: 'patient.merged', occurredAt: new Date().toISOString(), data: { sourceId: source.patientId, targetId: target.patientId } });
    const src = await prisma.stay.findUniqueOrThrow({ where: { id: source.stay.id } });
    expect(src).toMatchObject({ status: 'CANCELLED', patientId: target.patientId });
    expect(src.cancelReason).toMatch(/fusion/);
    expect((await prisma.stay.findUniqueOrThrow({ where: { id: target.stay.id } })).status).toBe('ADMITTED');
    // rejeu : sans effet
    await bus.dispatch({ eventId: randomUUID(), type: 'patient.merged', occurredAt: new Date().toISOString(), data: { sourceId: source.patientId, targetId: target.patientId } });
    expect(await prisma.stay.count({ where: { patientId: target.patientId } })).toBe(2);
  });
});
