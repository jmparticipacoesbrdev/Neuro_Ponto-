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
