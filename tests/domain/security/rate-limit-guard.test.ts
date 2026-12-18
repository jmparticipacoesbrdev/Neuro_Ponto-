import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A04-04: o limitador distingue falha transitória (fallback local por instância) de falha
// permanente (configuração/contrato: alerta próprio; convites recusam, kiosk usa o local).

type RpcResult = { data: unknown; error: { code: string; message: string } | null; status: number };
let rpcImpl: (signal: AbortSignal | undefined) => Promise<RpcResult>;
let lastSignal: AbortSignal | undefined;
const logs: Array<{ level: string; event: string; ctx?: Record<string, unknown> }> = [];

vi.mock('@/infrastructure/supabase/anon', () => ({
  createSupabaseAnonServerClient: async () => ({
    rpc: () => {
      let signal: AbortSignal | undefined;
      const builder = {
        abortSignal(s: AbortSignal) {
          signal = s;
          return builder;
        },
        then(resolve: (v: RpcResult) => unknown, reject: (e: unknown) => unknown) {
          lastSignal = signal;
          return rpcImpl(signal).then(resolve, reject);
        },
      };
      return builder;
    },
  }),
}));

vi.mock('@/infrastructure/observability/request-context', () => {
  const record = (level: string) => (event: string, ctx?: Record<string, unknown>) => logs.push({ level, event, ctx });
  return {
    getRequestId: async () => undefined,
    requestLogger: async () => ({ debug: record('debug'), info: record('info'), warn: record('warn'), error: record('error') }),
  };
});

const { consumeRateLimit, rateLimitedResponse, RATE_LIMIT_RPC_TIMEOUT_MS } = await import(
  '@/infrastructure/security/rate-limit-guard'
);
const { RATE_LIMIT_RULES } = await import('@/domain/security/rate-limit-proof');

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54421',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key-123',
  CLOSURE_HMAC_KEY: 'ab'.repeat(32),
  BIOMETRIC_ENCRYPTION_KEY: 'cd'.repeat(32),
};

beforeEach(() => {
  logs.length = 0;
  lastSignal = undefined;
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  rpcImpl = async () => ({ data: { allowed: true, retry_after_seconds: 0 }, error: null, status: 200 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const ok = (allowed: boolean): RpcResult => ({
  data: { allowed, retry_after_seconds: allowed ? 0 : 42 }, error: null, status: 200,
});
const pgError = (status: number, code: string): RpcResult => ({ data: null, error: { code, message: code }, status });

const PERMANENT: Array<[string, () => Promise<RpcResult>]> = [
  ['prova recusada (42501)', async () => pgError(401, '42501')],
  ['bucket ou entrada inválidos (22023)', async () => pgError(400, '22023')],
  ['função ausente (PGRST202)', async () => pgError(404, 'PGRST202')],
  ['resposta fora do contrato', async () => ({ data: { allowed: 'sim' }, error: null, status: 200 })],
];
const TRANSIENT: Array<[string, () => Promise<RpcResult>]> = [
  ['rede (status 0)', async () => ({ data: null, error: { code: '', message: 'TypeError: fetch failed' }, status: 0 })],
  ['PostgREST sem banco (503 PGRST001)', async () => pgError(503, 'PGRST001')],
  ['statement timeout (57014)', async () => pgError(500, '57014')],
  ['exceção ao chamar', async () => { throw new TypeError('fetch failed'); }],
];

async function exhaust(bucket: Parameters<typeof consumeRateLimit>[0], parts: string[]) {
  const decisions = [];
  for (let i = 0; i <= RATE_LIMIT_RULES[bucket].limit; i++) decisions.push(await consumeRateLimit(bucket, parts));
  return decisions;
}

describe('consumeRateLimit — caminho normal', () => {
  it('repassa a decisão do banco e usa um prazo na RPC', async () => {
    rpcImpl = async () => ok(true);
    expect(await consumeRateLimit('invitation_claim:ip', ['198.51.100.1'])).toMatchObject({ allowed: true });
    expect(lastSignal).toBeInstanceOf(AbortSignal);
    rpcImpl = async () => ok(false);
    const blocked = await consumeRateLimit('invitation_claim:ip', ['198.51.100.1']);
    expect(blocked).toMatchObject({ allowed: false, retryAfterSeconds: 42 });
    expect(rateLimitedResponse(blocked).status).toBe(429);
  });
});

describe('consumeRateLimit — falha permanente', () => {
  it.each(PERMANENT)('convites recusam com 503 e alerta próprio: %s', async (_label, impl) => {
    rpcImpl = impl;
    const decision = await consumeRateLimit('invitation_claim:ip', [randomUUID()]);
    expect(decision.allowed).toBe(false);
    const res = rateLimitedResponse(decision);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'RATE_LIMIT_UNAVAILABLE' });
    expect(logs.map((l) => `${l.level}:${l.event}`)).toContain('error:rate-limit.misconfigured');
  });

  it.each(PERMANENT)('kiosk segue com o limitador local, que bloqueia no limite: %s', async (_label, impl) => {
    rpcImpl = impl;
    const decisions = await exhaust('kiosk_punch:cpf', [randomUUID(), '52998224725']);
    expect(decisions.slice(0, -1).every((d) => d.allowed)).toBe(true);
    const last = decisions.at(-1)!;
    expect(last.allowed).toBe(false);
    expect(rateLimitedResponse(last).status).toBe(429);
    expect(logs.some((l) => l.event === 'rate-limit.misconfigured')).toBe(true);
  });

  it('chave HMAC ausente conta como falha permanente', async () => {
    vi.stubEnv('CLOSURE_HMAC_KEY', '');
    const decision = await consumeRateLimit('invitation_claim:user', [randomUUID()]);
    expect(rateLimitedResponse(decision).status).toBe(503);
    expect(logs.some((l) => l.event === 'rate-limit.misconfigured')).toBe(true);
  });
});

describe('consumeRateLimit — falha transitória', () => {
  it.each(TRANSIENT)('usa o limitador local com os limites do banco: %s', async (_label, impl) => {
    rpcImpl = impl;
    const decisions = await exhaust('invitation_claim:ip', [randomUUID()]);
    expect(decisions.slice(0, -1).every((d) => d.allowed)).toBe(true);
    expect(rateLimitedResponse(decisions.at(-1)!).status).toBe(429);
    expect(logs.map((l) => l.event)).toContain('rate-limit.unavailable');
    expect(logs.some((l) => l.event === 'rate-limit.misconfigured')).toBe(false);
  });

  it('o limitador local separa sujeitos diferentes', async () => {
    rpcImpl = TRANSIENT[0]![1];
    await exhaust('invitation_claim:ip', ['203.0.113.10']);
    expect((await consumeRateLimit('invitation_claim:ip', ['203.0.113.11'])).allowed).toBe(true);
  });

  it('RPC sem resposta: aborta no prazo e cai no limitador local', async () => {
    vi.useFakeTimers();
    rpcImpl = (signal) => new Promise(() => void signal); // nunca responde, nem ao abort
    const pending = consumeRateLimit('kiosk_punch:ip', [randomUUID()]);
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_RPC_TIMEOUT_MS + 10);
    expect(await pending).toMatchObject({ allowed: true });
    expect(lastSignal?.aborted).toBe(true);
    expect(logs.map((l) => l.event)).toContain('rate-limit.unavailable');
  });
});
