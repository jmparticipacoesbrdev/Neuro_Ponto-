import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientIp, clientIpKey } from '@/infrastructure/security/client-ip';

// A04-04: uma única fonte de IP (TRUSTED_PROXY_COUNT), inclusive para evidências gravadas.
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54421');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key-123');
  vi.stubEnv('CLOSURE_HMAC_KEY', 'ab'.repeat(32));
  vi.stubEnv('BIOMETRIC_ENCRYPTION_KEY', 'cd'.repeat(32));
});
afterEach(() => vi.unstubAllEnvs());

const h = (xff: string | null, realIp: string | null = null) => {
  const headers = new Headers();
  if (xff !== null) headers.set('x-forwarded-for', xff);
  if (realIp !== null) headers.set('x-real-ip', realIp);
  return headers;
};

describe('clientIp', () => {
  it('ignora o valor forjado à esquerda conforme TRUSTED_PROXY_COUNT', () => {
    vi.stubEnv('TRUSTED_PROXY_COUNT', '1');
    expect(clientIp(h('6.6.6.6, 203.0.113.7'))).toBe('203.0.113.7');
    vi.stubEnv('TRUSTED_PROXY_COUNT', '2');
    expect(clientIp(h('6.6.6.6, 198.51.100.9, 172.70.1.1'))).toBe('198.51.100.9');
  });

  it('sem proxy confiável (0) ou sem cabeçalho válido, IP desconhecido', () => {
    vi.stubEnv('TRUSTED_PROXY_COUNT', '0');
    expect(clientIp(h('203.0.113.7'))).toBeNull();
    expect(clientIpKey(h('203.0.113.7'))).toBe('unknown');
    vi.stubEnv('TRUSTED_PROXY_COUNT', '1');
    expect(clientIp(h('nao-e-ip'))).toBeNull();
    expect(clientIp(h(null, '203.0.113.8'))).toBe('203.0.113.8');
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe('arquitetura', () => {
  it('nenhuma rota ou página lê X-Forwarded-For / X-Real-IP diretamente', () => {
    const root = path.resolve(__dirname, '../../../src/app');
    const offenders = walk(root)
      .filter((file) => /['"`]x-(forwarded-for|real-ip)['"`]/i.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });
});
