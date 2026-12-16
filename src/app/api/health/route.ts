import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { getEnvEvaluation } from '@/infrastructure/config/env';
import { requestLogger } from '@/infrastructure/observability/request-context';
import { FixedWindowRateLimiter } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const STARTED_AT = Date.now();
const DB_TIMEOUT_MS = 2_000;
const NO_STORE = { 'Cache-Control': 'no-store' };

// Sondas de orquestrador/monitor: limite por instância contra abuso do ping ao banco.
const limiter = new FixedWindowRateLimiter({
  windowMs: 60_000,
  perKeyLimit: 120,
  globalLimit: 2_000,
  maxKeys: 10_000,
});

function clientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (forwarded || request.headers.get('x-real-ip')?.trim() || 'unknown').slice(0, 64);
}

/** Ping ao Postgres via PostgREST com a chave anon, sem sessão e sem service_role. */
async function pingDatabase(url: string, anonKey: string): Promise<boolean> {
  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await client
    .rpc('health_ping')
    .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
  return !error && data === true;
}

/**
 * GET /api/health          → readiness (ambiente + banco): 200 ok | 503 degraded
 * GET /api/health?probe=live → liveness (processo responde), sem tocar no banco
 * Nunca expõe valores de variáveis, mensagens de erro internas ou nomes de host.
 */
export async function GET(request: Request) {
  const limit = limiter.hit(clientKey(request));
  if (!limit.allowed) {
    return NextResponse.json(
      { status: 'rate_limited' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(limit.retryAfterSeconds ?? 60) } },
    );
  }

  const probe = new URL(request.url).searchParams.get('probe');
  if (probe === 'live') {
    return NextResponse.json({ status: 'ok' }, { headers: NO_STORE });
  }

  const log = await requestLogger('/api/health');
  const evaluation = getEnvEvaluation();
  let database: 'ok' | 'fail' | 'skipped' = 'skipped';
  if (evaluation.env) {
    try {
      database = (await pingDatabase(evaluation.env.supabaseUrl, evaluation.env.supabaseAnonKey))
        ? 'ok'
        : 'fail';
    } catch {
      database = 'fail';
    }
  }

  const healthy = evaluation.ok && database === 'ok';
  if (!healthy) {
    log.warn('health.degraded', {
      env: evaluation.ok ? 'ok' : 'fail',
      invalidVariables: evaluation.issues.map((i) => i.variable),
      database,
    });
  }

  return NextResponse.json(
    {
      status: healthy ? 'ok' : 'degraded',
      checks: { env: evaluation.ok ? 'ok' : 'fail', database },
      serviceRoleKeyPresent: evaluation.serviceRoleKeyPresent,
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      version: process.env.APP_VERSION?.trim() || null,
    },
    { status: healthy ? 200 : 503, headers: NO_STORE },
  );
}
