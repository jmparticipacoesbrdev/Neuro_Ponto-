import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  rateLimitSubject,
  resolveClientIp,
  signRateLimitProof,
  type RateLimitBucket,
} from '@/domain/security/rate-limit-proof';
import { getServerEnv } from '@/infrastructure/config/env';
import { requestLogger } from '@/infrastructure/observability/request-context';
import { createSupabaseAnonServerClient } from '@/infrastructure/supabase/anon';

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

const resultSchema = z.object({
  allowed: z.boolean(),
  retry_after_seconds: z.number().int().nonnegative(),
});

/** IP do cliente conforme TRUSTED_PROXY_COUNT; 'unknown' quando não identificável. */
export function clientIpKey(headers: Headers): string {
  let proxies = 1;
  try {
    proxies = getServerEnv().trustedProxyCount;
  } catch {
    // ambiente inválido: o boot já barra em produção; mantém o padrão
  }
  return resolveClientIp(headers.get('x-forwarded-for'), headers.get('x-real-ip'), proxies) ?? 'unknown';
}

/**
 * Consome 1 unidade do bucket no Postgres (contador compartilhado entre instâncias).
 * Fail-open aprovado: indisponibilidade do banco/RPC não vira 429; vira log de erro.
 */
export async function consumeRateLimit(
  bucket: RateLimitBucket,
  parts: readonly string[],
): Promise<RateLimitDecision> {
  const log = await requestLogger('rate-limit');
  try {
    const key = getServerEnv().closureHmacKey;
    const subject = rateLimitSubject(bucket, parts, key);
    const db = await createSupabaseAnonServerClient();
    const { data, error } = await db.rpc('consume_rate_limit', {
      p_bucket: bucket,
      p_subject: subject,
      p_proof: signRateLimitProof(bucket, subject, key),
    });
    if (error) throw new Error(`consume_rate_limit: ${error.code ?? 'erro'}`);
    const result = resultSchema.parse(data);
    if (!result.allowed) {
      log.warn('rate-limit.blocked', { bucket, retryAfterSeconds: result.retry_after_seconds });
    }
    return { allowed: result.allowed, retryAfterSeconds: result.retry_after_seconds };
  } catch (err) {
    log.error('rate-limit.unavailable', { bucket, err });
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export function rateLimitedResponse(decision: RateLimitDecision): NextResponse {
  return NextResponse.json(
    { code: 'RATE_LIMITED', message: 'Muitas tentativas. Aguarde e tente novamente.' },
    { status: 429, headers: { 'Retry-After': String(Math.max(1, decision.retryAfterSeconds)) } },
  );
}
