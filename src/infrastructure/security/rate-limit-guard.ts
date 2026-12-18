import 'server-only';
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  RATE_LIMIT_RULES,
  classifyRateLimitFailure,
  rateLimitSubject,
  signRateLimitProof,
  type RateLimitBucket,
} from '@/domain/security/rate-limit-proof';
import { getServerEnv } from '@/infrastructure/config/env';
import { requestLogger } from '@/infrastructure/observability/request-context';
import { createSupabaseAnonServerClient } from '@/infrastructure/supabase/anon';
import { FixedWindowRateLimiter } from '@/lib/rate-limit';

export { clientIp, clientIpKey } from '@/infrastructure/security/client-ip';

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  /** A04-04: 'unavailable' = limitador mal configurado numa rota que recusa (503). */
  reason?: 'limit' | 'unavailable';
}

/** Prazo máximo da RPC; estourado, conta como falha transitória. */
export const RATE_LIMIT_RPC_TIMEOUT_MS = 2_000;

const resultSchema = z.object({
  allowed: z.boolean(),
  retry_after_seconds: z.number().int().nonnegative(),
});

class RateLimitFailure extends Error {
  constructor(
    readonly kind: 'transient' | 'permanent',
    readonly code: string,
  ) {
    super(`consume_rate_limit: ${code}`);
    this.name = 'RateLimitFailure';
  }
}

// Limitador local por instância, com os limites do banco: proteção durante falhas da RPC.
const localLimiters = new Map<RateLimitBucket, FixedWindowRateLimiter>();
function localDecision(bucket: RateLimitBucket, parts: readonly string[]): RateLimitDecision {
  const rule = RATE_LIMIT_RULES[bucket];
  let limiter = localLimiters.get(bucket);
  if (!limiter) {
    limiter = new FixedWindowRateLimiter({
      windowMs: rule.windowSeconds * 1000,
      perKeyLimit: rule.limit,
      globalLimit: Number.MAX_SAFE_INTEGER,
      maxKeys: 10_000,
    });
    localLimiters.set(bucket, limiter);
  }
  // Em memória só fica o hash (nunca IP/CPF em claro).
  const key = createHash('sha256').update(`${bucket}|${parts.join('|')}`).digest('hex');
  const hit = limiter.hit(key);
  return hit.allowed
    ? { allowed: true, retryAfterSeconds: 0 }
    : { allowed: false, retryAfterSeconds: hit.retryAfterSeconds ?? rule.windowSeconds, reason: 'limit' };
}

async function callRpc(bucket: RateLimitBucket, parts: readonly string[]): Promise<RateLimitDecision> {
  let key: string;
  try {
    key = getServerEnv().closureHmacKey;
  } catch {
    throw new RateLimitFailure('permanent', 'ENV_INVALID');
  }
  const subject = rateLimitSubject(bucket, parts, key);
  const db = await createSupabaseAnonServerClient();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new RateLimitFailure('transient', 'TIMEOUT'));
    }, RATE_LIMIT_RPC_TIMEOUT_MS);
  });
  try {
    const request = db
      .rpc('consume_rate_limit', {
        p_bucket: bucket,
        p_subject: subject,
        p_proof: signRateLimitProof(bucket, subject, key),
      })
      .abortSignal(controller.signal);
    const { data, error, status } = await Promise.race([
      Promise.resolve(request).catch((err: unknown) => {
        throw err instanceof RateLimitFailure ? err : new RateLimitFailure('transient', 'FETCH_FAILED');
      }),
      timeout,
    ]);
    if (error) {
      throw new RateLimitFailure(classifyRateLimitFailure({ status, code: error.code }), error.code || `HTTP_${status}`);
    }
    const parsed = resultSchema.safeParse(data);
    if (!parsed.success) throw new RateLimitFailure('permanent', 'CONTRACT');
    return parsed.data.allowed
      ? { allowed: true, retryAfterSeconds: 0 }
      : { allowed: false, retryAfterSeconds: parsed.data.retry_after_seconds, reason: 'limit' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Consome 1 unidade do bucket no Postgres (contador compartilhado entre instâncias).
 * A04-04: falha transitória → limitador local (log rate-limit.unavailable); falha
 * permanente → alerta rate-limit.misconfigured e a política do bucket ('deny' = 503,
 * 'local' = limitador local, para não interromper a marcação no kiosk).
 */
export async function consumeRateLimit(
  bucket: RateLimitBucket,
  parts: readonly string[],
): Promise<RateLimitDecision> {
  const log = await requestLogger('rate-limit');
  try {
    const decision = await callRpc(bucket, parts);
    if (!decision.allowed) log.warn('rate-limit.blocked', { bucket, retryAfterSeconds: decision.retryAfterSeconds });
    return decision;
  } catch (err) {
    const failure = err instanceof RateLimitFailure ? err : new RateLimitFailure('transient', 'UNEXPECTED');
    if (failure.kind === 'permanent') {
      const policy = RATE_LIMIT_RULES[bucket].onPermanentFailure;
      log.error('rate-limit.misconfigured', { bucket, code: failure.code, policy });
      if (policy === 'deny') return { allowed: false, retryAfterSeconds: 60, reason: 'unavailable' };
    } else {
      log.error('rate-limit.unavailable', { bucket, code: failure.code, fallback: 'local' });
    }
    return localDecision(bucket, parts);
  }
}

export function rateLimitedResponse(decision: RateLimitDecision): NextResponse {
  const retryAfter = String(Math.max(1, decision.retryAfterSeconds));
  if (decision.reason === 'unavailable') {
    return NextResponse.json(
      { code: 'RATE_LIMIT_UNAVAILABLE', message: 'Serviço temporariamente indisponível. Tente novamente em instantes.' },
      { status: 503, headers: { 'Retry-After': retryAfter } },
    );
  }
  return NextResponse.json(
    { code: 'RATE_LIMITED', message: 'Muitas tentativas. Aguarde e tente novamente.' },
    { status: 429, headers: { 'Retry-After': retryAfter } },
  );
}
