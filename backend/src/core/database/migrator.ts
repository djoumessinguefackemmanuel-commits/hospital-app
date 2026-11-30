import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/**
 * Migrateur SQL versionné. Chaque dossier `prisma/migrations/<horodatage>_<nom>/migration.sql` est
 * appliqué une fois, dans l'ordre, dans sa propre transaction ; son empreinte SHA-256 est enregistrée.
 * Une migration déjà appliquée puis modifiée est refusée (dérive). Un verrou consultatif empêche deux
 * instances de migrer en même temps. Ce migrateur remplace `prisma migrate deploy` (qui exige un
 * binaire téléchargé au moment de l'exécution) : les fichiers restent compatibles Prisma.
 */
export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrationReport {
  applied: string[];
  skipped: string[];
  warnings: string[];
}

const LOCK_KEY = 727999;

export function loadMigrations(dir: string): MigrationFile[] {
  if (!existsSync(dir)) throw new Error(`Dossier de migrations introuvable : ${dir}`);
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, 'migration.sql')))
    .map((e) => e.name)
    .sort()
    .map((name) => {
      const sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8');
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
}

export async function migrate(databaseUrl: string, dir: string, log: (m: string) => void = () => undefined): Promise<MigrationReport> {
  const files = loadMigrations(dir);
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const report: MigrationReport = { applied: [], skipped: [], warnings: [] };
  client.on('notice', (n) => {
    if (n.message) report.warnings.push(n.message);
  });
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS public._hms_migrations (
      name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Map((await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM public._hms_migrations')).rows.map((r) => [r.name, r.checksum]));

    for (const known of done.keys()) {
      if (!files.some((f) => f.name === known)) throw new Error(`Migration appliquée mais absente du dépôt : ${known}`);
    }
    for (const f of files) {
      const prev = done.get(f.name);
      if (prev !== undefined) {
        if (prev !== f.checksum) throw new Error(`Migration modifiée après application : ${f.name} (ne jamais éditer une migration appliquée, en ajouter une nouvelle)`);
        report.skipped.push(f.name);
        continue;
      }
      log(`→ ${f.name}`);
      try {
        await client.query('BEGIN');
        await client.query(f.sql);
        await client.query('INSERT INTO public._hms_migrations (name, checksum) VALUES ($1, $2)', [f.name, f.checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`Échec de la migration ${f.name} : ${err instanceof Error ? err.message : String(err)}`);
      }
      report.applied.push(f.name);
    }

    const ext = await client.query("SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'");
    const constraint = await client.query("SELECT 1 FROM pg_constraint WHERE conname = 'appointments_no_overlap'");
    if (constraint.rowCount === 0) {
      report.warnings.push(
        ext.rowCount === 0
          ? 'Extension btree_gist absente : la contrainte anti-chevauchement des rendez-vous n\'existe pas (verrou applicatif seul). Voir docs/deploiement-base-de-donnees.md.'
          : 'Contrainte appointments_no_overlap absente alors que btree_gist est installée.',
      );
    }
    return report;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}
