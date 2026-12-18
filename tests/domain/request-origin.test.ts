import { describe, expect, it } from 'vitest';
import { evaluateWriteOrigin, parseAllowedOrigins } from '@/lib/request-origin';

// A04-03: gravações em /api/* só aceitam a origem configurada (Origin + Fetch Metadata, OWASP).
const ALLOWED = ['https://ponto.example.com'];
const write = (over: Partial<Parameters<typeof evaluateWriteOrigin>[0]> = {}) =>
  evaluateWriteOrigin({ method: 'POST', pathname: '/api/active-org', origin: null, secFetchSite: null, allowed: ALLOWED, ...over });

describe('evaluateWriteOrigin', () => {
  it('mesma origem configurada: permite', () => {
    expect(write({ origin: 'https://ponto.example.com', secFetchSite: 'same-origin' })).toBe('allow');
    expect(write({ origin: 'https://PONTO.example.com' })).toBe('allow');
  });

  it('outro site, outro subdomínio, null, porta ou esquema diferentes: recusa', () => {
    for (const origin of [
      'https://evil.example', 'https://rh.example.com', 'https://evil.ponto.example.com', 'null',
      'https://ponto.example.com:8443', 'http://ponto.example.com', 'https://ponto.example.com.evil.io', '',
    ]) {
      expect(write({ origin }), origin).toBe('reject');
    }
  });

  it('sem Origin, Fetch Metadata decide: só same-origin passa', () => {
    expect(write({ secFetchSite: 'same-origin' })).toBe('allow');
    for (const site of ['same-site', 'cross-site', 'none']) expect(write({ secFetchSite: site }), site).toBe('reject');
  });

  it('Origin confiável não é anulada por Sec-Fetch-Site divergente', () => {
    expect(write({ origin: 'https://ponto.example.com', secFetchSite: 'cross-site' })).toBe('reject');
  });

  it('sem Origin e sem Sec-Fetch-Site: cliente fora do navegador, permite', () => {
    expect(write()).toBe('allow');
  });

  it('leituras, rotas fora de /api e o coletor CSP ficam fora da política', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(write({ method, origin: 'https://evil.example' })).toBe('skip');
    expect(write({ pathname: '/login', origin: 'https://evil.example' })).toBe('skip');
    expect(write({ pathname: '/api/csp-report', origin: 'null' })).toBe('skip');
    for (const method of ['PUT', 'PATCH', 'DELETE']) expect(write({ method, origin: 'https://evil.example' })).toBe('reject');
  });

  it('sem origens configuradas, nada de fora passa', () => {
    expect(write({ allowed: [], origin: 'https://ponto.example.com' })).toBe('reject');
  });
});

describe('parseAllowedOrigins', () => {
  it('normaliza origens e recusa valores com caminho, curinga ou esquema inválido', () => {
    expect(parseAllowedOrigins('https://Ponto.Example.com, http://127.0.0.1:3100')).toEqual({
      origins: ['https://ponto.example.com', 'http://127.0.0.1:3100'], invalid: [],
    });
    expect(parseAllowedOrigins('https://a.com/app, *, ftp://b.com, https://ok.com').invalid).toEqual(['https://a.com/app', '*', 'ftp://b.com']);
    expect(parseAllowedOrigins('').origins).toEqual([]);
  });
});
