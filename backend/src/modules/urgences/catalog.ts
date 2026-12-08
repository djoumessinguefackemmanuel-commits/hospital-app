export const URGENCES_PERMISSION_CATALOG: { code: string; resource: string; action: string }[] = [
  { code: 'URGENCES_VISIT_CREATE', resource: 'VISIT', action: 'CREATE' },
  { code: 'URGENCES_VISIT_READ', resource: 'VISIT', action: 'READ' },
  { code: 'URGENCES_VISIT_ORIENT', resource: 'VISIT', action: 'ORIENT' },
  { code: 'URGENCES_TRIAGE_CREATE', resource: 'TRIAGE', action: 'CREATE' },
  { code: 'URGENCES_CARE_TAKE', resource: 'CARE', action: 'TAKE' },
  { code: 'URGENCES_ALERT_RECEIVE', resource: 'ALERT', action: 'RECEIVE' },
];
