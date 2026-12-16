import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import {
  rateLimitSubject,
  signRateLimitProof,
  type RateLimitBucket,
} from '@/domain/security/rate-limit-proof';

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const HMAC_KEY = process.env.CLOSURE_HMAC_KEY ?? '';

// Dois clientes anon independentes simulam duas instâncias da aplicação.
const instanceA = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
const instanceB = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });

function psql(sql: string): string {
  return execFileSync('docker', ['exec', 'supabase_db_neuro-ponto', 'psql', '-U', 'postgres', '-Atc', sql], {
    encoding: 'utf8',
  }).trim();
}

async function hit(client: typeof instanceA, bucket: RateLimitBucket, subject: string) {
  const { data, error } = await client.rpc('consume_rate_limit', {
    p_bucket: bucket,
    p_subject: subject,
    p_proof: signRateLimitProof(bucket, subject, HMAC_KEY),
  });
  if (error) throw new Error(`${error.code}: ${error.message}`);
  return data as { allowed: boolean; limit: number; remaining: number; retry_after_seconds: number };
}

describe('Fase 4D Integration — rate limit persistente no Postgres', () => {
  it('anon com prova válida consome a cota; estouro devolve allowed=false com retry_after', async () => {
    const subject = rateLimitSubject('invitation_claim:user', [randomUUID()], HMAC_KEY);
    for (let i = 1; i <= 5; i++) {
      const r = await hit(instanceA, 'invitation_claim:user', subject);
      expect(r).toMatchObject({ allowed: true, limit: 5, remaining: 5 - i, retry_after_seconds: 0 });
    }
    const blocked = await hit(instanceA, 'invitation_claim:user', subject);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retry_after_seconds).toBeGreaterThan(0);
    expect(blocked.retry_after_seconds).toBeLessThanOrEqual(900);
  });

  it('contador compartilhado entre instâncias (kiosk_punch:cpf = 10 a cada 15 min)', async () => {
    const subject = rateLimitSubject('kiosk_punch:cpf', [`np_totem_${randomUUID()}`, '52998224725'], HMAC_KEY);
    const results = [];
    for (let i = 0; i < 11; i++) {
      results.push((await hit(i % 2 === 0 ? instanceA : instanceB, 'kiosk_punch:cpf', subject)).allowed);
    }
    expect(results).toEqual([...Array(10).fill(true), false]);

    const otherCpf = rateLimitSubject('kiosk_punch:cpf', [`np_totem_${randomUUID()}`, '11144477735'], HMAC_KEY);
    expect((await hit(instanceB, 'kiosk_punch:cpf', otherCpf)).allowed).toBe(true);
  });

  it('prova inválida, bucket desconhecido e subject malformado são recusados', async () => {
    const subject = 'd'.repeat(64);
    const badProof = await instanceA.rpc('consume_rate_limit', {
      p_bucket: 'kiosk_punch:ip',
      p_subject: subject,
      p_proof: 'e'.repeat(64),
    });
    expect(badProof.error?.code).toBe('42501');

    const unknown = await instanceA.rpc('consume_rate_limit', {
      p_bucket: 'login:ip',
      p_subject: subject,
      p_proof: 'e'.repeat(64),
    });
    expect(unknown.error?.code).toBe('22023');

    const malformed = await instanceA.rpc('consume_rate_limit', {
      p_bucket: 'kiosk_punch:ip',
      p_subject: '203.0.113.7',
      p_proof: 'e'.repeat(64),
    });
    expect(malformed.error?.code).toBe('22023');
  });

  it('tabela privada: anon/authenticated sem acesso e sem IP em claro', () => {
    expect(psql("select has_table_privilege('anon', 'np_rate.hits', 'SELECT')")).toBe('f');
    expect(psql("select has_table_privilege('authenticated', 'np_rate.hits', 'INSERT')")).toBe('f');
    expect(psql("select has_schema_privilege('anon', 'np_rate', 'USAGE')")).toBe('f');
    expect(psql("select count(*) from np_rate.hits where subject !~ '^[a-f0-9]{64}$'")).toBe('0');
  });

  it('janelas expiradas do bucket são limpas incrementalmente', async () => {
    const stale = 'f'.repeat(64);
    psql(
      `insert into np_rate.hits (bucket, subject, window_start, hits) values ('kiosk_punch:device', '${stale}', now() - interval '2 hours', 3) on conflict do nothing`,
    );
    const subject = rateLimitSubject('kiosk_punch:device', [`np_totem_${randomUUID()}`], HMAC_KEY);
    await hit(instanceA, 'kiosk_punch:device', subject);
    expect(psql(`select count(*) from np_rate.hits where subject = '${stale}'`)).toBe('0');
  });
});
