import 'server-only';
import { createHmac } from 'node:crypto';

/**
 * Método NETWORK da batida: o servidor atesta o IP público de onde a batida veio.
 * register_punch confere HMAC-SHA256('punch-network-v1|<user>|<idempotencyKey>|<ip>')
 * contra np_closure.signing_key; sem a prova, um IP enviado direto à RPC não comprova
 * nada. A prova fica presa ao usuário e à chave de idempotência (não serve para outra batida).
 */
export function signPunchNetworkProof(
  userId: string,
  idempotencyKey: string,
  clientIp: string,
  hmacKeyHex: string,
): string {
  if (!/^[a-f0-9]{64}$/i.test(hmacKeyHex)) {
    throw new Error('Chave HMAC da prova de rede inválida.');
  }
  return createHmac('sha256', Buffer.from(hmacKeyHex, 'hex'))
    .update(`punch-network-v1|${userId}|${idempotencyKey}|${clientIp}`, 'utf8')
    .digest('hex');
}

export type PunchVerificationMethod = 'GPS' | 'NETWORK' | 'QR';

export const PUNCH_VERIFICATION_METHODS: readonly PunchVerificationMethod[] = ['GPS', 'NETWORK', 'QR'];

export const PUNCH_VERIFICATION_LABELS: Record<PunchVerificationMethod, string> = {
  GPS: 'GPS',
  NETWORK: 'rede da empresa',
  QR: 'QR Code do totem',
};

/** "methods=GPS,NETWORK" (mensagem de LOCATION_NOT_VERIFIED) → métodos conhecidos. */
export function parseMethodsFromDbMessage(message: string): PunchVerificationMethod[] {
  const match = /methods=([A-Z,]*)/.exec(message);
  if (!match) return [];
  return match[1]!
    .split(',')
    .filter((m): m is PunchVerificationMethod => (PUNCH_VERIFICATION_METHODS as readonly string[]).includes(m));
}

/** Métodos efetivos: exceção do colaborador ou os da filial (filial sem métodos e modo ≠ NONE → GPS). */
export function effectiveVerificationMethods(
  geofenceMode: 'STRICT' | 'AUDIT' | 'NONE',
  branchMethods: readonly string[] | null | undefined,
  employeeOverride: readonly string[] | null | undefined,
): PunchVerificationMethod[] {
  if (geofenceMode === 'NONE') return [];
  const source = employeeOverride ?? (branchMethods && branchMethods.length > 0 ? branchMethods : ['GPS']);
  return PUNCH_VERIFICATION_METHODS.filter((m) => source.includes(m));
}

export function describeMethods(methods: readonly PunchVerificationMethod[]): string {
  const labels = methods.map((m) => PUNCH_VERIFICATION_LABELS[m]);
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} ou ${labels[labels.length - 1]}`;
}
