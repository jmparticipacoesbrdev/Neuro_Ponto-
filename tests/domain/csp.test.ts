import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  buildReportingEndpointsHeader,
  resolveRequestOrigin,
  generateCspNonce,
} from '@/lib/csp';

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name!, values];
      }),
  );
}

describe('Content-Security-Policy com nonce', () => {
  const nonce = 'bm9uY2UtZGUtdGVzdGU=';

  it('restringe scripts ao nonce da requisição com strict-dynamic, sem unsafe-inline', () => {
    const d = directives(
      buildContentSecurityPolicy({ nonce, supabaseUrl: 'http://127.0.0.1:54421', isDevelopment: false }),
    );
    expect(d.get('script-src')).toEqual(["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"]);
    expect(d.get('default-src')).toEqual(["'self'"]);
    expect(d.get('object-src')).toEqual(["'none'"]);
    expect(d.get('frame-ancestors')).toEqual(["'none'"]);
    expect(d.get('base-uri')).toEqual(["'self'"]);
    expect(d.get('form-action')).toEqual(["'self'"]);
    expect(d.get('img-src')).toEqual(["'self'", 'data:', 'blob:']);
  });

  it('libera o Supabase (HTTP e WebSocket) somente em connect-src', () => {
    const d = directives(
      buildContentSecurityPolicy({ nonce, supabaseUrl: 'https://abc.supabase.co/', isDevelopment: false }),
    );
    expect(d.get('connect-src')).toEqual(["'self'", 'https://abc.supabase.co', 'wss://abc.supabase.co']);
    expect(d.get('script-src')).not.toContain('https://abc.supabase.co');
  });

  it('adiciona unsafe-eval apenas em desenvolvimento (React Refresh)', () => {
    const dev = directives(buildContentSecurityPolicy({ nonce, supabaseUrl: undefined, isDevelopment: true }));
    expect(dev.get('script-src')).toContain("'unsafe-eval'");
    expect(dev.get('connect-src')).toEqual(["'self'"]);
    const prod = directives(buildContentSecurityPolicy({ nonce, supabaseUrl: undefined, isDevelopment: false }));
    expect(prod.get('script-src')).not.toContain("'unsafe-eval'");
  });

  it('ignora URL do Supabase inválida ou com esquema não HTTP', () => {
    for (const bad of ['javascript:alert(1)', 'não é url', "https://x.co; script-src *"]) {
      const d = directives(buildContentSecurityPolicy({ nonce, supabaseUrl: bad, isDevelopment: false }));
      expect(d.get('connect-src')).toEqual(["'self'"]);
    }
  });

  it('envia violações para /api/csp-report via report-to (Reporting API) e report-uri (legado)', () => {
    const d = directives(
      buildContentSecurityPolicy({ nonce, supabaseUrl: undefined, isDevelopment: false }),
    );
    expect(d.get('report-to')).toEqual(['csp-endpoint']);
    expect(d.get('report-uri')).toEqual(['/api/csp-report']);
    expect(buildReportingEndpointsHeader('https://app.neuroponto.com.br')).toBe(
      'csp-endpoint="https://app.neuroponto.com.br/api/csp-report"',
    );
    expect(() => buildReportingEndpointsHeader('javascript:alert(1)')).toThrow();
  });

  it('deriva a origem pública dos cabeçalhos Host/X-Forwarded-Proto, rejeitando valores forjados', () => {
    const h = (init: Record<string, string>) => new Headers(init);
    expect(resolveRequestOrigin(h({ host: '127.0.0.1:3100' }), 'http:')).toBe('http://127.0.0.1:3100');
    expect(
      resolveRequestOrigin(h({ host: 'app.neuroponto.com.br', 'x-forwarded-proto': 'https, http' }), 'http:'),
    ).toBe('https://app.neuroponto.com.br');
    expect(resolveRequestOrigin(h({ host: 'evil.com"; x="1' }), 'https:')).toBeNull();
    expect(resolveRequestOrigin(h({ host: 'a.b', 'x-forwarded-proto': 'javascript' }), 'https:')).toBe('https://a.b');
    expect(resolveRequestOrigin(h({}), 'https:')).toBeNull();
  });

  it('rejeita nonce fora do formato base64', () => {
    expect(() =>
      buildContentSecurityPolicy({ nonce: "x'; script-src *", supabaseUrl: undefined, isDevelopment: false }),
    ).toThrow();
  });

  it('gera nonces base64 de 128 bits, distintos a cada chamada', () => {
    const a = generateCspNonce();
    const b = generateCspNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(a).not.toBe(b);
  });
});
