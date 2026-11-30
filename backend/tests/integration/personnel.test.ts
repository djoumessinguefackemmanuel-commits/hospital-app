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

maybe('API personnel : contacts d\'alerte (PostgreSQL réel)', () => {
  const prisma = createPrisma(url ?? 'postgresql://invalide');
  const app = buildApp({
    logger: createLogger('silent'), bus: new EventBus(new PrismaOutboxStore(prisma)), uow: new PrismaUnitOfWork(prisma), cache: new MemoryCache(), audit: new PrismaAuditWriter(prisma),
    jwtSecret: 'j'.repeat(40), encryptionKey: randomBytes(32).toString('base64'), corsOrigins: [], ...prismaRepositories(prisma),
  });
  const api = request(app);
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  let agent: { id: string; token: string };
  let hr: string;
  let nobody: string;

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
    return { id: user.id, token: res.body.data.accessToken as string };
  }

  beforeAll(async () => {
    agent = await account('rhagent', ['RH_PROFIL_SELF']);
    hr = (await account('rhhr', ['RH_PROFIL_READ', 'RH_PROFIL_UPDATE'])).token;
    nobody = (await account('rhnobody', [])).token;
  });
  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 500));
    await prisma.$disconnect();
  });

  it('un agent règle son propre contact ; SMS impossible sans téléphone', async () => {
    expect((await api.get('/api/v1/personnel/profiles/me').set(bearer(agent.token))).status).toBe(404);
    expect((await api.put('/api/v1/personnel/profiles/me').set(bearer(agent.token)).send({ channels: ['SMS'] })).body.code).toBe('phone_required');
    expect((await api.put('/api/v1/personnel/profiles/me').set(bearer(agent.token)).send({})).status).toBe(400);
    expect((await api.put('/api/v1/personnel/profiles/me').set(bearer(agent.token)).send({ phone: 'abc' })).status).toBe(400);
    const ok = await api.put('/api/v1/personnel/profiles/me').set(bearer(agent.token)).send({ phone: '+33 6 99 88 77 66', channels: ['EMAIL', 'SMS'], alertEmail: `alerte-${run}@test.local` });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ channels: ['EMAIL', 'SMS'], alertsEnabled: true });
    expect((await api.get('/api/v1/personnel/profiles/me').set(bearer(agent.token))).body.data.phone).toBe('+33 6 99 88 77 66');
    expect((await api.get('/api/v1/personnel/profiles/me').set(bearer(nobody))).status).toBe(403);
  });

  it('un agent ne peut ni modifier sa fonction ni lire les autres ; les RH le peuvent', async () => {
    await api.put('/api/v1/personnel/profiles/me').set(bearer(agent.token)).send({ jobTitle: 'Directeur' });
    expect((await prisma.staffProfile.findUniqueOrThrow({ where: { userId: agent.id } })).jobTitle).toBeNull();
    expect((await api.get(`/api/v1/personnel/profiles/${agent.id}`).set(bearer(agent.token))).status).toBe(403);
    expect((await api.get('/api/v1/personnel/profiles').set(bearer(agent.token))).status).toBe(403);
    const upd = await api.put(`/api/v1/personnel/profiles/${agent.id}`).set(bearer(hr)).send({ jobTitle: 'Infirmier', alertsEnabled: false });
    expect(upd.body.data).toMatchObject({ jobTitle: 'Infirmier', alertsEnabled: false });
    const list = await api.get('/api/v1/personnel/profiles').set(bearer(hr));
    expect(list.body.data.map((p: { userId: string }) => p.userId)).toContain(agent.id);
    expect((await api.get(`/api/v1/personnel/profiles/${randomUUID()}`).set(bearer(hr))).status).toBe(404);
  });
});
