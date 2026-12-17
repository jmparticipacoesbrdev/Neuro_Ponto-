import { describe, expect, it } from 'vitest';
import {
  assertSafeUrl,
  checkSecurityHeaders,
  findLeaks,
  parseForbiddenValues,
  previousMonthInSaoPaulo,
} from '../../scripts/ops/lib/smoke.mjs';

describe('assertSafeUrl', () => {
  it('aceita https e http apenas em 127.0.0.1/localhost', () => {
    expect(assertSafeUrl('https://ponto.exemplo.com.br', 'X').origin).toBe('https://ponto.exemplo.com.br');
    expect(assertSafeUrl('http://127.0.0.1:3100', 'X').port).toBe('3100');
    expect(assertSafeUrl('http://localhost:3000/', 'X').hostname).toBe('localhost');
  });

  it('recusa http em host remoto (credenciais em texto claro)', () => {
    expect(() => assertSafeUrl('http://ponto.exemplo.com.br', 'SMOKE_BASE_URL')).toThrow(/SMOKE_BASE_URL.*https/);
    expect(() => assertSafeUrl('http://10.0.0.5:3000', 'X')).toThrow(/https/);
    expect(() => assertSafeUrl('http://127.0.0.1.evil.com', 'X')).toThrow(/https/);
  });

  it('recusa URL inválida, outro esquema e credenciais embutidas', () => {
    expect(() => assertSafeUrl('nao-e-url', 'X')).toThrow();
    expect(() => assertSafeUrl('ftp://127.0.0.1', 'X')).toThrow();
    expect(() => assertSafeUrl('https://user:pw@exemplo.com', 'X')).toThrow(/credenciais/);
  });
});

describe('parseForbiddenValues', () => {
  it('ignora linhas vazias, comentários e valores curtos; aceita NOME=valor', () => {
    const text = [
      '# chaves de produção',
      '',
      '   ',
      'CLOSURE_HMAC_KEY=' + 'a1'.repeat(32),
      'curto',
      '"' + 'segredo-entre-aspas-123' + '"',
      'SUPABASE_SERVICE_ROLE_KEY="eyJhbGciOiJIUzI1NiJ9.abc.def"',
    ].join('\n');
    expect(parseForbiddenValues(text)).toEqual([
      { label: 'CLOSURE_HMAC_KEY', value: 'a1'.repeat(32) },
      { label: 'linha 6', value: 'segredo-entre-aspas-123' },
      { label: 'SUPABASE_SERVICE_ROLE_KEY', value: 'eyJhbGciOiJIUzI1NiJ9.abc.def' },
    ]);
  });
});

describe('findLeaks', () => {
  const forbidden = [{ label: 'CLOSURE_HMAC_KEY', value: 'f'.repeat(64) }];

  it('detecta valor em cabeçalho e em corpo, sem devolver o valor', () => {
    const leaks = findLeaks(forbidden, {
      headers: new Headers({ 'x-debug': `k=${'f'.repeat(64)}` }),
      body: Buffer.from('ok'),
    });
    expect(leaks).toEqual([{ label: 'CLOSURE_HMAC_KEY', where: 'header x-debug' }]);
    const inBody = findLeaks(forbidden, { headers: new Headers(), body: Buffer.from(`<p>${'f'.repeat(64)}</p>`) });
    expect(inBody).toEqual([{ label: 'CLOSURE_HMAC_KEY', where: 'body' }]);
    expect(JSON.stringify(leaks) + JSON.stringify(inBody)).not.toContain('f'.repeat(64));
  });

  it('resposta limpa não acusa nada', () => {
    expect(findLeaks(forbidden, { headers: new Headers({ a: 'b' }), body: Buffer.from('limpo') })).toEqual([]);
  });
});

describe('checkSecurityHeaders', () => {
  const good = () =>
    new Headers({
      'content-security-policy': "default-src 'self'; script-src 'self' 'nonce-abc123'; frame-ancestors 'none'",
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'strict-transport-security': 'max-age=63072000; includeSubDomains',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=(self)',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'x-request-id': '0b0e3b1e-8a1d-4f3c-9d55-0a4b0c1e2f3a',
    });

  it('aceita o conjunto esperado', () => {
    expect(checkSecurityHeaders(good())).toEqual([]);
  });

  it('aponta cada cabeçalho ausente ou fraco', () => {
    const h = good();
    h.delete('x-frame-options');
    h.set('content-security-policy', "default-src 'self'");
    h.set('permissions-policy', 'camera=(self)');
    h.set('x-powered-by', 'Next.js');
    const problems = checkSecurityHeaders(h);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('x-frame-options'),
        expect.stringContaining('nonce'),
        expect.stringContaining('camera'),
        expect.stringContaining('x-powered-by'),
      ]),
    );
  });
});

describe('previousMonthInSaoPaulo', () => {
  it('usa o fuso de São Paulo na virada do mês', () => {
    // 01/03 00:30 UTC = 28/02 21:30 em São Paulo -> mês anterior é janeiro
    expect(previousMonthInSaoPaulo(new Date('2026-03-01T00:30:00Z'))).toBe('2026-01');
    expect(previousMonthInSaoPaulo(new Date('2026-01-15T12:00:00Z'))).toBe('2025-12');
  });
});
