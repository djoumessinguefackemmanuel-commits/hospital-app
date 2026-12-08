import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';

/**
 * Garde-fou « schema.prisma ⇄ migrations » : après application de toutes les migrations, chaque table, colonne
 * (et son caractère nullable) et chaque enum déclarés dans schema.prisma doivent exister en base, et inversement.
 * Une modification du schéma sans migration (ou l'inverse) fait échouer ce test, donc la CI.
 * Le schéma est lu directement dans prisma/schema.prisma (le DMMF d'exécution n'expose ni @@schema ni la nullabilité).
 */
const url = process.env['TEST_DATABASE_URL'];
const maybe = url ? describe : describe.skip;

/** Tables techniques hors Prisma. */
const IGNORED_TABLES = new Set(['public._hms_migrations']);

/** `list` : colonne tableau — Prisma les crée nullables, nous les durcissons parfois (NOT NULL DEFAULT) : les deux sont acceptés. */
interface Column { name: string; optional: boolean; list: boolean }
interface Model { name: string; schema: string; table: string; columns: Column[] }
interface Enum { name: string; schema: string; dbName: string; values: string[] }

export function parseSchema(source: string): { models: Model[]; enums: Enum[] } {
  const blocks = [...source.matchAll(/^(model|enum)\s+(\w+)\s*\{([\s\S]*?)^\}/gm)].map((m) => ({ kind: m[1]!, name: m[2]!, body: m[3]! }));
  const names = new Set(blocks.map((b) => b.name));
  const lines = (body: string) => body.split('\n').map((l) => l.replace(/\/\/.*$/, '').trim()).filter(Boolean);
  const models: Model[] = [];
  const enums: Enum[] = [];
  for (const b of blocks) {
    const schema = /@@schema\("(\w+)"\)/.exec(b.body)?.[1] ?? 'public';
    const dbName = /@@map\("(\w+)"\)/.exec(b.body)?.[1] ?? b.name;
    if (b.kind === 'enum') {
      enums.push({ name: b.name, schema, dbName, values: lines(b.body).filter((l) => !l.startsWith('@@')).map((l) => /@map\("(\w+)"\)/.exec(l)?.[1] ?? l.split(/\s+/)[0]!) });
      continue;
    }
    const columns: Column[] = [];
    for (const l of lines(b.body).filter((x) => !x.startsWith('@@'))) {
      const [field, rawType] = l.split(/\s+/);
      const type = rawType!.replace(/[?[\]]/g, '');
      if (names.has(type) && !blocks.find((x) => x.name === type && x.kind === 'enum')) continue; // relation, pas une colonne
      columns.push({ name: /@map\("(\w+)"\)/.exec(l)?.[1] ?? field!, optional: rawType!.endsWith('?'), list: rawType!.endsWith('[]') });
    }
    models.push({ name: b.name, schema, table: dbName, columns });
  }
  return { models, enums };
}

maybe('schema.prisma et migrations SQL sont synchronisés', () => {
  let db: Client;
  const { models, enums } = parseSchema(readFileSync(resolve('prisma/schema.prisma'), 'utf8'));
  beforeAll(async () => {
    db = new Client({ connectionString: url });
    await db.connect();
  });
  afterAll(() => db.end());

  it('le schéma est bien lu (garde contre un analyseur vide)', () => {
    expect(models.length).toBeGreaterThan(20);
    expect(enums.length).toBeGreaterThan(5);
    expect(models.find((m) => m.table === 'wards')?.columns.find((c) => c.name === 'name')).toEqual({ name: 'name', optional: false, list: false });
    expect(models.find((m) => m.table === 'stays')?.columns.find((c) => c.name === 'bed_id')?.optional).toBe(true);
  });

  it('chaque modèle a sa table et chaque champ sa colonne, avec la même nullabilité', async () => {
    const problems: string[] = [];
    for (const m of models) {
      const { rows } = await db.query<{ column_name: string; is_nullable: string }>(
        'SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
        [m.schema, m.table],
      );
      if (rows.length === 0) {
        problems.push(`table absente : ${m.schema}.${m.table}`);
        continue;
      }
      const cols = new Map(rows.map((r) => [r.column_name, r.is_nullable === 'YES']));
      for (const c of m.columns) {
        const nullable = cols.get(c.name);
        if (nullable === undefined) problems.push(`colonne absente : ${m.table}.${c.name}`);
        else if (!c.list && nullable !== c.optional) problems.push(`nullabilité différente : ${m.table}.${c.name} (schéma ${c.optional ? 'optionnel' : 'requis'}, base ${nullable ? 'nullable' : 'NOT NULL'})`);
        cols.delete(c.name);
      }
      for (const extra of cols.keys()) problems.push(`colonne en base absente du schéma : ${m.table}.${extra}`);
    }
    expect(problems).toEqual([]);
  });

  it('aucune table en base sans modèle (hors tables techniques)', async () => {
    const declared = new Set(models.map((m) => `${m.schema}.${m.table}`));
    const { rows } = await db.query<{ t: string }>(
      `SELECT table_schema || '.' || table_name AS t FROM information_schema.tables
       WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema')`,
    );
    expect(rows.map((r) => r.t).filter((t) => !declared.has(t) && !IGNORED_TABLES.has(t))).toEqual([]);
  });

  it('les enums ont exactement les mêmes valeurs', async () => {
    const problems: string[] = [];
    for (const e of enums) {
      const { rows } = await db.query<{ v: string }>(
        `SELECT e.enumlabel AS v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE t.typname = $1 AND n.nspname = $2`,
        [e.dbName, e.schema],
      );
      const inDb = rows.map((r) => r.v).sort();
      const inSchema = [...e.values].sort();
      if (JSON.stringify(inDb) !== JSON.stringify(inSchema)) problems.push(`enum ${e.name} : base [${inDb}] ≠ schéma [${inSchema}]`);
    }
    expect(problems).toEqual([]);
  });
});
