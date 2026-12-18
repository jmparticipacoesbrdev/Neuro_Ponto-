import 'server-only';
import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

/**
 * Rate limit persistente (Postgres): identificação do cliente e provas HMAC.
 * O banco só recebe subjects HMAC (nunca IP/CPF em claro) e confere a prova contra
 * np_closure.signing_key, impedindo que terceiros consumam a cota alheia via RPC.
 */
export const RATE_LIMIT_BUCKETS = [
  'kiosk_punch:ip',
  'kiosk_punch:device',
  'kiosk_punch:cpf',
  'invitation_claim:ip',
  'invitation_claim:user',
] as const;

export type RateLimitBucket = (typeof RATE_LIMIT_BUCKETS)[number];

/**
 * Espelho dos limites da RPC consume_rate_limit (a fonte é a migration; o teste de
 * integração confere que coincidem). Usado pelo limitador local durante falhas do banco.
 * onPermanentFailure (A04-04): 'deny' recusa (503) quando o limitador está mal configurado;
 * 'local' segue com o limitador por instância para não interromper a marcação.
 */
export const RATE_LIMIT_RULES: Record<
  RateLimitBucket,
  { limit: number; windowSeconds: number; onPermanentFailure: 'deny' | 'local' }
> = {
  'kiosk_punch:ip': { limit: 120, windowSeconds: 60, onPermanentFailure: 'local' },
  'kiosk_punch:device': { limit: 60, windowSeconds: 60, onPermanentFailure: 'local' },
  'kiosk_punch:cpf': { limit: 10, windowSeconds: 900, onPermanentFailure: 'local' },
  'invitation_claim:ip': { limit: 10, windowSeconds: 900, onPermanentFailure: 'deny' },
  'invitation_claim:user': { limit: 5, windowSeconds: 900, onPermanentFailure: 'deny' },
};

const TRANSIENT_SQLSTATE = /^(08|53|57|58)|^(40001|40P01)$/;
const TRANSIENT_POSTGREST = new Set(['PGRST000', 'PGRST001', 'PGRST002', 'PGRST003']);

/**
 * Falha transitória (rede, prazo, banco/PostgREST fora do ar, conflito de concorrência)
 * versus permanente (prova recusada, permissão, função ou bucket inexistente, contrato).
 */
export function classifyRateLimitFailure(failure: { status?: number; code?: string } | null): 'transient' | 'permanent' {
  if (!failure) return 'transient';
  const code = failure.code ?? '';
  if (TRANSIENT_POSTGREST.has(code) || TRANSIENT_SQLSTATE.test(code)) return 'transient';
  // Permissão (42), dado inválido (22), exceção da função (P0) e cache de schema (PGRST2xx).
  if (/^(42|22|P0)|^PGRST2/.test(code)) return 'permanent';
  const status = failure.status ?? 0;
  if (status === 0 || status >= 500) return 'transient';
  return 'permanent';
}

const HEX64 = /^[a-f0-9]{64}$/;

function keyBytes(hmacKeyHex: string): Buffer {
  if (!/^[a-f0-9]{64}$/i.test(hmacKeyHex)) {
    throw new Error('Chave HMAC do rate limit inválida.');
  }
  return Buffer.from(hmacKeyHex, 'hex');
}

function assertBucket(bucket: string): asserts bucket is RateLimitBucket {
  if (!(RATE_LIMIT_BUCKETS as readonly string[]).includes(bucket)) {
    throw new Error('Bucket de rate limit desconhecido.');
  }
}

function normalizeIp(candidate: string | undefined | null): string | null {
  const value = candidate?.trim();
  if (!value) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  if (mapped && isIP(mapped[1]!) === 4) return mapped[1]!;
  const family = isIP(value);
  if (family === 4) return value;
  if (family === 6) return value.toLowerCase();
  return null;
}

/**
 * IP do cliente a partir de X-Forwarded-For, contando `trustedProxyCount` proxies
 * confiáveis da direita para a esquerda (cada proxy acrescenta o IP de quem o chamou).
 * Com 0 proxies os cabeçalhos são falsificáveis e o IP é desconhecido (null).
 */
export function resolveClientIp(
  forwardedFor: string | null,
  realIp: string | null,
  trustedProxyCount: number,
): string | null {
  if (!Number.isInteger(trustedProxyCount) || trustedProxyCount <= 0) return null;
  const chain = (forwardedFor ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (chain.length > 0) {
    const index = chain.length - trustedProxyCount;
    return index >= 0 ? normalizeIp(chain[index]) : null;
  }
  return normalizeIp(realIp);
}

function encodePart(part: string): string {
  return part.replace(/%/g, '%25').replace(/\|/g, '%7C');
}

export function rateLimitSubject(bucket: RateLimitBucket, parts: readonly string[], hmacKeyHex: string): string {
  assertBucket(bucket);
  const payload = `rl-subject-v1|${bucket}|${parts.map(encodePart).join('|')}`;
  return createHmac('sha256', keyBytes(hmacKeyHex)).update(payload, 'utf8').digest('hex');
}

export function signRateLimitProof(bucket: RateLimitBucket, subject: string, hmacKeyHex: string): string {
  assertBucket(bucket);
  if (!HEX64.test(subject)) throw new Error('Subject de rate limit inválido.');
  return createHmac('sha256', keyBytes(hmacKeyHex))
    .update(`rate-limit-v1|${bucket}|${subject}`, 'utf8')
    .digest('hex');
}
