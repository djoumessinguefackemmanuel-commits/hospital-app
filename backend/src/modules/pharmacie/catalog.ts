export const PHARMACIE_PERMISSION_CATALOG: { code: string; resource: string; action: string }[] = [
  { code: 'PHARMACIE_CATALOG_READ', resource: 'CATALOG', action: 'READ' },
  { code: 'PHARMACIE_CATALOG_MANAGE', resource: 'CATALOG', action: 'MANAGE' },
  { code: 'PHARMACIE_STOCK_READ', resource: 'STOCK', action: 'READ' },
  { code: 'PHARMACIE_STOCK_MANAGE', resource: 'STOCK', action: 'MANAGE' },
  { code: 'PHARMACIE_PRESCRIPTION_PRESCRIBE', resource: 'PRESCRIPTION', action: 'PRESCRIBE' },
  { code: 'PHARMACIE_PRESCRIPTION_READ', resource: 'PRESCRIPTION', action: 'READ' },
  { code: 'PHARMACIE_PRESCRIPTION_VALIDATE', resource: 'PRESCRIPTION', action: 'VALIDATE' },
  { code: 'PHARMACIE_PRESCRIPTION_CANCEL', resource: 'PRESCRIPTION', action: 'CANCEL' },
  { code: 'PHARMACIE_DISPENSATION_CREATE', resource: 'DISPENSATION', action: 'CREATE' },
  { code: 'PHARMACIE_DISPENSATION_COUNTERSIGN', resource: 'DISPENSATION', action: 'COUNTERSIGN' },
  { code: 'PHARMACIE_ALERT_RECEIVE', resource: 'ALERT', action: 'RECEIVE' },
];
