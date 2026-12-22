export const LABO_PERMISSION_CATALOG: { code: string; resource: string; action: string }[] = [
  { code: 'LABO_CATALOG_READ', resource: 'CATALOG', action: 'READ' },
  { code: 'LABO_CATALOG_MANAGE', resource: 'CATALOG', action: 'MANAGE' },
  { code: 'LABO_ORDER_CREATE', resource: 'ORDER', action: 'CREATE' },
  { code: 'LABO_ORDER_READ', resource: 'ORDER', action: 'READ' },
  { code: 'LABO_SAMPLE_COLLECT', resource: 'SAMPLE', action: 'COLLECT' },
  { code: 'LABO_SAMPLE_RECEIVE', resource: 'SAMPLE', action: 'RECEIVE' },
  { code: 'LABO_RESULT_ENTER', resource: 'RESULT', action: 'ENTER' },
  { code: 'LABO_RESULT_VALIDATE', resource: 'RESULT', action: 'VALIDATE' },
];
