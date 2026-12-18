import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import {
  RATE_LIMIT_BUCKETS,
  RATE_LIMIT_RULES,
  classifyRateLimitFailure,
  rateLimitSubject,
  signRateLimitProof,
  type RateLimitBucket,
} from '@/domain/security/rate-limit-proof';

dotenv.config({ path: '.env.local' });
dotenv.config();

// A04-04: o que o limitador da aplicação supõe sobre o PostgREST real — códigos e status
// das falhas permanentes, limites espelhados, concorrência entre conexões e expiração.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const HMAC_KEY = process.env.CLOSURE_HMAC_KEY ?? '';
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const db = new pg.Pool({ connectionString: DB_URL, max: 2 });
afterAll(() => db.end());

const newInstance = () => createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });

function call(client: ReturnType<typeof newInstance>, bucket: RateLimitBucket, subject: string) {
  return client.rpc('consume_rate_limit', {
    p_bucket: bucket,
    p_subject: subject,
    p_proof: signRateLimitProof(bucket, subject, HMAC_KEY),
  });
}

describe('A04-04 — falhas reais do PostgREST e classificação', () => {
  it('prova de outra chave (configuração divergente): 42501, permanente', async () => {
    const subject = rateLimitSubject('invitation_claim:ip', [randomUUID()], HMAC_KEY);
    const res = await newInstance().rpc('consume_rate_limit', {
      p_bucket: 'invitation_claim:ip',
      p_subject: subject,
      p_proof: signRateLimitProof('invitation_claim:ip', subject, 'ef'.repeat(32)),
    });
    expect(res.error?.code).toBe('42501');
    expect(classifyRateLimitFailure({ status: res.status, code: res.error?.code })).toBe('permanent');
  });

  it('bucket desconhecido: 22023, permanente', async () => {
    const res = await newInstance().rpc('consume_rate_limit', {
      p_bucket: 'login:ip', p_subject: 'a'.repeat(64), p_proof: 'b'.repeat(64),
    });
    expect(res.error?.code).toBe('22023');
    expect(classifyRateLimitFailure({ status: res.status, code: res.error?.code })).toBe('permanent');
  });

  it('função ausente ou assinatura diferente: PGRST202, permanente', async () => {
    const res = await (newInstance() as unknown as { rpc: (fn: string, args: object) => PromiseLike<{ status: number; error: { code: string } | null }> })
      .rpc('consume_rate_limit_v2', { p_bucket: 'kiosk_punch:ip' });
    expect(res.error?.code).toBe('PGRST202');
    expect(classifyRateLimitFailure({ status: res.status, code: res.error?.code })).toBe('permanent');
  });

  it('PostgREST inalcançável: status 0, transitória', async () => {
    const offline = createClient('http://127.0.0.1:54429', ANON_KEY, { auth: { persistSession: false } });
    const res = await call(offline, 'kiosk_punch:ip', 'c'.repeat(64));
    expect(res.status).toBe(0);
    expect(classifyRateLimitFailure({ status: res.status, code: res.error?.code })).toBe('transient');
  });

  it('statement timeout no banco: 57014, transitória', async () => {
    expect(classifyRateLimitFailure({ status: 500, code: '57014' })).toBe('transient');
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '10ms'");
      const err = await client.query('SELECT pg_sleep(1)').catch((e: { code: string }) => e);
      expect((err as { code: string }).code).toBe('57014');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('A04-04 — limites e janelas', () => {
  it.each(RATE_LIMIT_BUCKETS)('limite do fallback local igual ao do banco: %s', async (bucket) => {
    const subject = rateLimitSubject(bucket, [randomUUID()], HMAC_KEY);
    const { data, error } = await call(newInstance(), bucket, subject);
    expect(error).toBeNull();
    expect((data as { limit: number }).limit).toBe(RATE_LIMIT_RULES[bucket].limit);
    const { rows } = await db.query<{ window_start: Date }>(
      'SELECT window_start FROM np_rate.hits WHERE bucket = $1 AND subject = $2', [bucket, subject],
    );
    const seconds = rows[0]!.window_start.getTime() / 1000;
    expect(seconds % RATE_LIMIT_RULES[bucket].windowSeconds).toBe(0);
  });

  it('20 chamadas simultâneas de 4 instâncias: exatamente o limite passa', async () => {
    const bucket: RateLimitBucket = 'invitation_claim:ip';
    const subject = rateLimitSubject(bucket, [randomUUID()], HMAC_KEY);
    const instances = [newInstance(), newInstance(), newInstance(), newInstance()];
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => call(instances[i % 4]!, bucket, subject)),
    );
    expect(results.every((r) => r.error === null)).toBe(true);
    expect(results.filter((r) => (r.data as { allowed: boolean }).allowed)).toHaveLength(RATE_LIMIT_RULES[bucket].limit);
  });

  it('janela expirada libera de novo o mesmo sujeito', async () => {
    const bucket: RateLimitBucket = 'invitation_claim:user';
    const subject = rateLimitSubject(bucket, [randomUUID()], HMAC_KEY);
    const client = newInstance();
    for (let i = 0; i < RATE_LIMIT_RULES[bucket].limit; i++) await call(client, bucket, subject);
    expect(((await call(client, bucket, subject)).data as { allowed: boolean }).allowed).toBe(false);

    // Simula a passagem do tempo: a janela atual passa a ser a anterior.
    await db.query(
      `UPDATE np_rate.hits SET window_start = window_start - make_interval(secs => $3)
        WHERE bucket = $1 AND subject = $2`,
      [bucket, subject, RATE_LIMIT_RULES[bucket].windowSeconds],
    );
    const after = (await call(client, bucket, subject)).data as { allowed: boolean; remaining: number };
    expect(after).toMatchObject({ allowed: true, remaining: RATE_LIMIT_RULES[bucket].limit - 1 });
  });
});
