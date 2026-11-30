export const ADMISSION_PERMISSION_CATALOG: { code: string; resource: string; action: string }[] = [
  { code: 'ADMISSION_ADMISSION_READ', resource: 'ADMISSION', action: 'READ' },
  { code: 'ADMISSION_ADMISSION_CREATE', resource: 'ADMISSION', action: 'CREATE' },
  { code: 'ADMISSION_ADMISSION_ORIENT', resource: 'ADMISSION', action: 'ORIENT' },
  { code: 'ADMISSION_ADMISSION_CANCEL', resource: 'ADMISSION', action: 'CANCEL' },
  { code: 'ADMISSION_ADMISSION_CALL', resource: 'ADMISSION', action: 'CALL' },
  { code: 'ADMISSION_DISPLAY_READ', resource: 'DISPLAY', action: 'READ' },
  { code: 'ADMISSION_ALERT_RECEIVE', resource: 'ALERT', action: 'RECEIVE' },
];
