import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { loadMigrations, migrate } from '../../src/core/database/migrator';

const url = process.env['TEST_DATABASE_URL'];
const maybe = url ? describe : describe.skip;

function withDb(base: string, db: string): string {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString().replace('%2F', '/');
}

maybe('migrateur SQL (PostgreSQL réel, base jetable)', () => {
  const dbName = `hms_mig_${randomUUID().slice(0, 8)}`;
  let admin: Client;
  let target: string;

  beforeAll(async () => {
    admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    target = withDb(url as string, dbName);
  });
  afterAll(async () => {
    for (const n of [dbName, ...extra]) await admin.query(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`);
    await admin.end();
  });

  const extra: string[] = [];
  async function fresh(): Promise<string> {
    const name = `hms_mig_${randomUUID().slice(0, 8)}`;
    await admin.query(`CREATE DATABASE ${name}`);
    extra.push(name);
    return withDb(url as string, name);
  }

  const real = resolve('prisma/migrations');

  it('applique toutes les migrations du dépôt, puis ne fait rien au second passage', async () => {
    const first = await migrate(target, real);
    expect(first.applied).toEqual(loadMigrations(real).map((m) => m.name));
    expect(first.warnings.filter((w) => w.includes('btree_gist'))).toEqual([]);
    const second = await migrate(target, real);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toHaveLength(first.applied.length);
  });

  it('deux migrateurs simultanés ne rejouent rien', async () => {
    const [a, b] = await Promise.all([migrate(target, real), migrate(target, real)]);
    expect(a.applied.length + b.applied.length).toBe(0);
  });

  it('refuse une migration modifiée après application et une migration disparue', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    mkdirSync(join(dir, '20300101000000_a'));
    writeFileSync(join(dir, '20300101000000_a', 'migration.sql'), 'CREATE TABLE public.mig_a (id int);');
    const db = await fresh();
    await migrate(db, dir);
    writeFileSync(join(dir, '20300101000000_a', 'migration.sql'), 'CREATE TABLE public.mig_a (id bigint);');
    await expect(migrate(db, dir)).rejects.toThrow(/modifiée après application/);
    const empty = mkdtempSync(join(tmpdir(), 'mig-'));
    await expect(migrate(db, empty)).rejects.toThrow(/absente du dépôt/);
  });

  it('une migration en échec est annulée en entier et n\'est pas enregistrée', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    mkdirSync(join(dir, '20300102000000_bad'));
    writeFileSync(join(dir, '20300102000000_bad', 'migration.sql'), 'CREATE TABLE public.mig_ok (id int); SELECT 1/0;');
    const db = await fresh();
    await expect(migrate(db, dir)).rejects.toThrow(/20300102000000_bad/);
    const c = new Client({ connectionString: db });
    await c.connect();
    expect((await c.query("SELECT to_regclass('public.mig_ok') AS t")).rows[0].t).toBeNull();
    await c.end();
  });

  it('signale l\'absence de la contrainte anti-chevauchement', async () => {
    const c = new Client({ connectionString: target });
    await c.connect();
    await c.query('ALTER TABLE consultation.appointments DROP CONSTRAINT appointments_no_overlap');
    await c.end();
    const r = await migrate(target, real);
    expect(r.warnings.join(' ')).toMatch(/anti-chevauchement|appointments_no_overlap/);
  });
});
