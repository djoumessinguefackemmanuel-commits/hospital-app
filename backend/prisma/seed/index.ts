/* eslint-disable no-console */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { PARAMETRE_CATALOG, PARAMETRAGE_PERMISSIONS } from '../../src/modules/parametrage/catalog';
import { AUTH_PERMISSION_CATALOG } from '../../src/modules/auth/catalog';
import { PATIENT_PERMISSION_CATALOG } from '../../src/modules/patients/catalog';
import { CONSULT_PERMISSION_CATALOG } from '../../src/modules/consultation/catalog';
import { NOTIF_PERMISSION_CATALOG } from '../../src/modules/notifications/catalog';
import { ADMISSION_PERMISSION_CATALOG } from '../../src/modules/admission/catalog';
import { PHARMACIE_PERMISSION_CATALOG } from '../../src/modules/pharmacie/catalog';
import { LABO_PERMISSION_CATALOG } from '../../src/modules/laboratoire/catalog';
import { URGENCES_PERMISSION_CATALOG } from '../../src/modules/urgences/catalog';
import { HOSPI_PERMISSION_CATALOG } from '../../src/modules/hospitalisation/catalog';
import { PERSONNEL_PERMISSION_CATALOG } from '../../src/modules/personnel/catalog';
import { hashPassword } from '../../src/core/security/password';

const ROLES = [
  'DIRECTEUR', 'CHEF_SERVICE', 'MEDECIN', 'CHIRURGIEN', 'ANESTHESISTE', 'OBSTETRICIEN', 'PEDIATRE', 'IDE', 'IADE', 'IBODE',
  'SAGE_FEMME', 'AIDE_SOIGNANT', 'PHARMACIEN', 'PREPARATEUR_PHARMA', 'BIOLOGISTE', 'TECH_LABO', 'RADIOLOGUE', 'MANIP_RADIO',
  'RECEPTIONNISTE', 'CAISSIER', 'GESTIONNAIRE_STOCK', 'RESP_RH', 'AGENT_SECURITE', 'ARCHIVISTE', 'AGENT_MAINTENANCE_BIO',
  'AGENT_HYGIENE', 'PATIENT', 'ADMIN_SYSTEME', 'AUDITEUR',
];

const label = (code: string) => code.toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Séparation des tâches : l'approbateur d'un paramètre critique n'est pas l'administrateur qui le modifie. */
const CLINICAL_READERS = ['MEDECIN', 'CHIRURGIEN', 'ANESTHESISTE', 'OBSTETRICIEN', 'PEDIATRE', 'IDE', 'IADE', 'IBODE', 'SAGE_FEMME', 'CHEF_SERVICE'];
const PRACTITIONERS = ['MEDECIN', 'CHIRURGIEN', 'OBSTETRICIEN', 'PEDIATRE'];
const HOSPI_READ = ['HOSPI_BED_READ', 'HOSPI_STAY_READ'];
const NURSES = ['IDE', 'SAGE_FEMME'];
const URG_READ = ['URGENCES_VISIT_READ'];
const ROLE_PERMISSIONS: Record<string, (code: string) => boolean> = {
  RECEPTIONNISTE: (c) => ['PATIENT_DOSSIER_READ', 'PATIENT_DOSSIER_CREATE', 'PATIENT_DOSSIER_UPDATE', 'PATIENT_FUSION_REQUEST', 'CONSULT_RDV_READ', 'CONSULT_RDV_CREATE', 'CONSULT_RDV_CANCEL', 'NOTIF_NOTIFICATION_READ', 'ADMISSION_ADMISSION_READ', 'ADMISSION_ADMISSION_CREATE', 'ADMISSION_ADMISSION_ORIENT', 'ADMISSION_ADMISSION_CALL', 'ADMISSION_DISPLAY_READ', 'HOSPI_BED_READ', 'HOSPI_STAY_READ', 'URGENCES_VISIT_READ', 'URGENCES_VISIT_CREATE'].includes(c),
  ARCHIVISTE: (c) => ['PATIENT_DOSSIER_READ', 'PATIENT_DOSSIER_UPDATE', 'PATIENT_FUSION_REQUEST'].includes(c),
  ...Object.fromEntries(CLINICAL_READERS.map((r) => [r, (c: string) => c === 'PATIENT_DOSSIER_READ' || c === 'CONSULT_RDV_READ' || c === 'ADMISSION_ADMISSION_READ' || HOSPI_READ.includes(c) || URG_READ.includes(c) || (NURSES.includes(r) && ['HOSPI_STAY_ASSIGN', 'URGENCES_TRIAGE_CREATE', 'LABO_CATALOG_READ', 'LABO_ORDER_READ', 'LABO_SAMPLE_COLLECT', 'PHARMACIE_PRESCRIPTION_READ'].includes(c))])),
  ...Object.fromEntries(
    PRACTITIONERS.map((r) => [r, (c: string) => ['PATIENT_DOSSIER_READ', 'CONSULT_RDV_READ', 'CONSULT_RDV_PRACTITIONER', 'HOSPI_BED_READ', 'HOSPI_STAY_READ', 'HOSPI_STAY_DISCHARGE', 'URGENCES_VISIT_READ', 'URGENCES_CARE_TAKE', 'URGENCES_VISIT_ORIENT', 'LABO_CATALOG_READ', 'LABO_ORDER_CREATE', 'LABO_ORDER_READ', 'LABO_ORDER_CANCEL', 'PHARMACIE_CATALOG_READ', 'PHARMACIE_PRESCRIPTION_PRESCRIBE', 'PHARMACIE_PRESCRIPTION_READ'].includes(c)]),
  ),
  CHEF_SERVICE: (c) => ['PATIENT_DOSSIER_READ', 'CONSULT_RDV_READ', 'CONSULT_RDV_CANCEL', 'CONSULT_RDV_CANCEL_LATE', 'CONSULT_AGENDA_UPDATE', 'ADMISSION_ADMISSION_READ', 'ADMISSION_ADMISSION_CANCEL', 'ADMISSION_ADMISSION_CALL', 'ADMISSION_ALERT_RECEIVE', 'HOSPI_BED_READ', 'HOSPI_BED_MANAGE', 'HOSPI_STAY_READ', 'HOSPI_STAY_ASSIGN', 'HOSPI_STAY_DISCHARGE', 'URGENCES_VISIT_READ', 'URGENCES_VISIT_CREATE', 'URGENCES_TRIAGE_CREATE', 'URGENCES_CARE_TAKE', 'URGENCES_VISIT_ORIENT', 'URGENCES_ALERT_RECEIVE'].includes(c),
  PHARMACIEN: (c) => ['PHARMACIE_CATALOG_READ', 'PHARMACIE_CATALOG_MANAGE', 'PHARMACIE_STOCK_READ', 'PHARMACIE_STOCK_MANAGE', 'PHARMACIE_PRESCRIPTION_READ', 'PHARMACIE_PRESCRIPTION_VALIDATE', 'PHARMACIE_DISPENSATION_CREATE', 'PHARMACIE_DISPENSATION_COUNTERSIGN', 'PHARMACIE_ALERT_RECEIVE', 'PATIENT_DOSSIER_READ'].includes(c),
  PREPARATEUR_PHARMA: (c) => ['PHARMACIE_CATALOG_READ', 'PHARMACIE_STOCK_READ', 'PHARMACIE_PRESCRIPTION_READ', 'PHARMACIE_DISPENSATION_CREATE', 'PATIENT_DOSSIER_READ'].includes(c),
  TECH_LABO: (c) => ['LABO_CATALOG_READ', 'LABO_ORDER_READ', 'LABO_SAMPLE_COLLECT', 'LABO_SAMPLE_RECEIVE', 'LABO_RESULT_ENTER', 'LABO_CRITICAL_ACK', 'PATIENT_DOSSIER_READ'].includes(c),
  BIOLOGISTE: (c) => ['LABO_CATALOG_READ', 'LABO_CATALOG_MANAGE', 'LABO_ORDER_READ', 'LABO_SAMPLE_RECEIVE', 'LABO_RESULT_VALIDATE', 'LABO_RESULT_CORRECT', 'LABO_CRITICAL_ACK', 'LABO_ALERT_RECEIVE', 'PATIENT_DOSSIER_READ'].includes(c),
  RESP_RH: (c) => ['RH_PROFIL_READ', 'RH_PROFIL_UPDATE'].includes(c),
  ADMIN_SYSTEME: (c) => c !== 'PARAM_PARAMETRE_APPROVE',
  DIRECTEUR: (c) => ['PARAM_PARAMETRE_READ', 'PARAM_PARAMETRE_APPROVE', 'AUTH_USER_READ', 'AUTH_ROLE_READ', 'PATIENT_FUSION_APPROVE', 'PATIENT_FUSION_REQUEST'].includes(c),
  AUDITEUR: (c) => ['PARAM_PARAMETRE_READ', 'AUTH_USER_READ', 'AUTH_ROLE_READ', 'AUTH_ROLE_EXPORT'].includes(c),
};

async function main() {
  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL requis');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

  const etab = await prisma.etablissement.upsert({
    where: { code: 'PRINCIPAL' },
    update: {},
    create: { code: 'PRINCIPAL', name: 'Établissement principal' },
  });

  const permissions = [
    ...PARAMETRAGE_PERMISSIONS.map((p) => ({ ...p, module: 'parametrage' })),
    ...AUTH_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'auth' })),
    ...PATIENT_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'patients' })),
    ...CONSULT_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'consultation' })),
    ...NOTIF_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'notifications' })),
    ...ADMISSION_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'admission' })),
    ...URGENCES_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'urgences' })),
    ...LABO_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'laboratoire' })),
    ...PHARMACIE_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'pharmacie' })),
    ...HOSPI_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'hospitalisation' })),
    ...PERSONNEL_PERMISSION_CATALOG.map((p) => ({ ...p, module: 'personnel' })),
  ];
  for (const p of permissions) {
    await prisma.permission.upsert({ where: { code: p.code }, update: {}, create: p });
  }
  for (const code of ROLES) {
    await prisma.role.upsert({ where: { code }, update: {}, create: { code, label: label(code), system: true } });
  }
  // Tout agent règle son propre contact d'alerte (RH_PROFIL_SELF) en plus des droits propres à son rôle.
  const roleRules = ROLES.filter((r) => r !== 'PATIENT').map((r) => [r, ROLE_PERMISSIONS[r] ?? (() => false)] as const);
  for (const [roleCode, rawAllow] of roleRules) {
    const allow = (c: string) => rawAllow(c) || c === 'RH_PROFIL_SELF';
    const role = await prisma.role.findUniqueOrThrow({ where: { code: roleCode } });
    for (const p of permissions.filter((x) => allow(x.code))) {
      const perm = await prisma.permission.findUniqueOrThrow({ where: { code: p.code } });
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: perm.id } },
        update: {},
        create: { roleId: role.id, permissionId: perm.id },
      });
    }
  }

  for (const d of PARAMETRE_CATALOG) {
    const data = {
      module: d.module,
      label: d.label as object,
      type: d.type,
      defaultValue: d.defaultValue as object,
      validation: d.validation as object,
      allowedScopes: d.allowedScopes,
      editPermission: d.editPermission,
      critical: d.critical,
    };
    await prisma.parametreDefinition.upsert({ where: { code: d.code }, update: data, create: { code: d.code, ...data } });
  }

  // Compte administrateur initial : uniquement si les deux variables sont fournies (jamais de secret en dur).
  const email = process.env['SEED_ADMIN_EMAIL']?.trim().toLowerCase();
  const password = process.env['SEED_ADMIN_PASSWORD'];
  if (email && password) {
    const existing = await prisma.user.findUnique({ where: { email } });
    if (!existing) {
      const role = await prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN_SYSTEME' } });
      const user = await prisma.user.create({
        data: { etablissementId: etab.id, email, displayName: 'Administrateur système', passwordHash: await hashPassword(password) },
      });
      await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
      console.log(`Administrateur créé : ${email} (second facteur à configurer à la première connexion)`);
    }
  } else {
    console.log('SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD absents : aucun administrateur créé.');
  }
  console.log(`Seed terminé : ${ROLES.length} rôles, ${permissions.length} permissions, ${PARAMETRE_CATALOG.length} paramètres.`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
