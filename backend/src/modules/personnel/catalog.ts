export const PERSONNEL_PERMISSION_CATALOG: { code: string; resource: string; action: string }[] = [
  { code: 'RH_PROFIL_READ', resource: 'PROFIL', action: 'READ' },
  { code: 'RH_PROFIL_UPDATE', resource: 'PROFIL', action: 'UPDATE' },
  /** Consulter et modifier SON propre contact d'alerte. */
  { code: 'RH_PROFIL_SELF', resource: 'PROFIL', action: 'SELF' },
];
