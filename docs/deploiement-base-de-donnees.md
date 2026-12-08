# Base de données : migrations et extension `btree_gist`

## Appliquer les migrations

```bash
DATABASE_URL=postgresql://… npm run db:migrate        # développement, CI
DATABASE_URL=postgresql://… npm run db:migrate:prod   # après `npm run build`
```

Le migrateur (`src/core/database/migrator.ts`) applique chaque dossier de `backend/prisma/migrations/`
dans l'ordre, chacun dans sa transaction, et enregistre son empreinte SHA-256 dans `public._hms_migrations`.

- Idempotent : relancé, il n'applique que ce qui manque.
- Verrouillé : deux instances qui migrent en même temps s'attendent (verrou consultatif PostgreSQL).
- Protégé contre la dérive : une migration déjà appliquée puis modifiée, ou disparue du dépôt, fait échouer
  l'exécution. On ajoute toujours une nouvelle migration, on n'en réédite jamais une appliquée.
- Atomique : une migration en échec est annulée en entier.

Il remplace `prisma migrate deploy`, qui télécharge un binaire au moment de l'exécution (impossible derrière un
pare-feu strict). `prisma generate` reste nécessaire à la construction de l'image.

À lancer comme étape de déploiement **avant** le démarrage des nouvelles instances (job d'initialisation Kubernetes,
`release_command`, étape CI/CD), jamais depuis chaque instance au démarrage.

## Extension `btree_gist`

Elle sert à la contrainte d'exclusion `appointments_no_overlap` (deux rendez-vous ne peuvent pas se chevaucher chez
un même praticien). Elle est disponible sur PostgreSQL géré chez les principaux hébergeurs (RDS/Aurora, Cloud SQL,
Azure Database, Neon, Supabase) ; `CREATE EXTENSION` demande parfois un rôle privilégié.

Ce qui se passe selon les cas :

| Situation | Effet |
| --- | --- |
| Extension installable par le rôle de migration | Contrainte créée automatiquement. |
| Extension absente / droits insuffisants | La migration **continue**, un avertissement est affiché par `db:migrate`. L'exclusivité des créneaux reste garantie par le verrou applicatif par praticien (`pg_advisory_xact_lock`), la contrainte n'étant que le filet de sécurité. |

Pour l'ajouter ensuite : `CREATE EXTENSION btree_gist;` par un administrateur, puis relancer la migration
d'ajout de la contrainte (nouvelle migration) — l'avertissement disparaît quand `appointments_no_overlap` existe.

## Garde-fou schéma ⇄ migrations

`tests/integration/schema-drift.test.ts` (exécuté par la CI après `db:migrate`) compare `prisma/schema.prisma` à la base
réellement migrée : tables, colonnes, nullabilité et valeurs d'enum, dans les deux sens. Modifier le schéma sans écrire la
migration correspondante (ou l'inverse) fait échouer la CI. Contraintes `CHECK`, index partiels et exclusions restent propres
aux migrations SQL (Prisma ne les décrit pas) et sont couverts par les tests d'intégration des modules.

Marche à suivre pour un changement de schéma : modifier `schema.prisma` → ajouter un dossier `prisma/migrations/<horodatage>_<nom>/migration.sql`
→ `npm run db:migrate` → `npx jest tests/integration/schema-drift.test.ts`.
