import { describe, expect, it } from 'vitest';
import { isSecureRequest } from '@/lib/cookie-security';

// A02-06: cookies de sessão e de organização ganham Secure sempre que a requisição chega por https.
describe('isSecureRequest', () => {
  const h = (init: Record<string, string> = {}) => new Headers(init);

  it('https direto ou declarado pelo proxy liga o Secure', () => {
    expect(isSecureRequest(h(), 'https:')).toBe(true);
    expect(isSecureRequest(h({ 'x-forwarded-proto': 'https' }), 'http:')).toBe(true);
    expect(isSecureRequest(h({ 'x-forwarded-proto': 'HTTPS, http' }), 'http:')).toBe(true);
  });

  it('http em todas as camadas mantém sem Secure (E2E local em 127.0.0.1)', () => {
    expect(isSecureRequest(h(), 'http:')).toBe(false);
    expect(isSecureRequest(h({ 'x-forwarded-proto': 'http' }), 'http:')).toBe(false);
  });

  it('cabeçalho forjado com http não desliga o Secure de uma conexão https', () => {
    expect(isSecureRequest(h({ 'x-forwarded-proto': 'http' }), 'https:')).toBe(true);
  });

  it('sem protocolo conhecido decide só pelo cabeçalho', () => {
    expect(isSecureRequest(h({ 'x-forwarded-proto': 'https' }))).toBe(true);
    expect(isSecureRequest(h())).toBe(false);
  });
});
