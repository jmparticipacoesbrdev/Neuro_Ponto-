export const AUDIT_EVENT_TYPES = [
  'TOTEM_CREATED',
  'TOTEM_REVOKED',
  'TOTEM_PIN_SET',
  'KIOSK_UNLOCKED',
  'TIMESHEET_CLOSED',
  'TIMESHEET_SIGNED',
  'FISCAL_EXPORTED',
  'PAYROLL_EXPORTED',
  'TIME_BANK_POLICY_CHANGED',
  'LGPD_CONSENT_GRANTED',
  'LGPD_CONSENT_REVOKED',
  'MEMBER_ADDED',
  'MEMBER_ROLE_CHANGED',
  'KEY_ROTATED',
] as const;

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

export const AUDIT_EVENT_LABELS: Record<AuditEventType, string> = {
  TOTEM_CREATED: 'Totem criado',
  TOTEM_REVOKED: 'Totem revogado',
  TOTEM_PIN_SET: 'PIN do kiosk definido',
  KIOSK_UNLOCKED: 'Kiosk desbloqueado',
  TIMESHEET_CLOSED: 'Espelho fechado',
  TIMESHEET_SIGNED: 'Espelho assinado',
  FISCAL_EXPORTED: 'Exportação fiscal (AFD/AEJ)',
  PAYROLL_EXPORTED: 'Exportação de folha',
  TIME_BANK_POLICY_CHANGED: 'Política de banco de horas alterada',
  LGPD_CONSENT_GRANTED: 'Consentimento biométrico concedido',
  LGPD_CONSENT_REVOKED: 'Consentimento biométrico revogado',
  MEMBER_ADDED: 'Membro adicionado',
  MEMBER_ROLE_CHANGED: 'Papel ou acesso de membro alterado',
  KEY_ROTATED: 'Rotação de chave',
};

export function isAuditEventType(value: string): value is AuditEventType {
  return (AUDIT_EVENT_TYPES as readonly string[]).includes(value);
}
