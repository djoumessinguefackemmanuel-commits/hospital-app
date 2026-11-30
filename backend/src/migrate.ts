import { resolve } from 'node:path';
import { migrate } from './core/database/migrator';

/** `npm run db:migrate` : applique les migrations en attente (idempotent, verrouillé). */
async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL est requis');
  const dir = resolve(process.env['MIGRATIONS_DIR'] ?? 'prisma/migrations');
  const report = await migrate(url, dir, (m) => process.stdout.write(`${m}\n`));
  process.stdout.write(`Migrations : ${report.applied.length} appliquée(s), ${report.skipped.length} déjà à jour.\n`);
  for (const w of report.warnings) process.stderr.write(`AVERTISSEMENT : ${w}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
