import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RATE_LIMIT_BUCKETS,
  rateLimitSubject,
  resolveClientIp,
  signRateLimitProof,
} from '@/domain/security/rate-limit-proof';

const KEY = 'ab'.repeat(32);

describe('resolveClientIp — X-Forwarded-For com proxies confiáveis', () => {
  it('com 1 proxy confiável usa a última entrada (adicionada pelo proxy), ignorando falsificação à esquerda', () => {
    expect(resolveClientIp('6.6.6.6, 203.0.113.7', null, 1)).toBe('203.0.113.7');
    expect(resolveClientIp('203.0.113.7', null, 1)).toBe('203.0.113.7');
  });

  it('com 2 proxies (ex.: Cloudflare + Nginx) usa a penúltima entrada', () => {
    expect(resolveClientIp('6.6.6.6, 198.51.100.9, 172.70.1.1', null, 2)).toBe('198.51.100.9');
  });

  it('com 0 proxies ignora cabeçalhos (falsificáveis) e retorna null', () => {
    expect(resolveClientIp('203.0.113.7', '203.0.113.8', 0)).toBeNull();
  });

  it('usa X-Real-IP quando não há X-Forwarded-For e normaliza IPv6 / IPv4 mapeado', () => {
    expect(resolveClientIp(null, '203.0.113.8', 1)).toBe('203.0.113.8');
    expect(resolveClientIp('2001:DB8::1', null, 1)).toBe('2001:db8::1');
    expect(resolveClientIp('::ffff:203.0.113.7', null, 1)).toBe('203.0.113.7');
  });

  it('retorna null para entradas inválidas ou cadeia mais curta que o número de proxies', () => {
    expect(resolveClientIp('not-an-ip', null, 1)).toBeNull();
    expect(resolveClientIp('203.0.113.7', null, 2)).toBeNull();
    expect(resolveClientIp('', '', 1)).toBeNull();
    expect(resolveClientIp('1.2.3.4:5678', null, 1)).toBeNull();
  });
});

describe('rateLimitSubject / signRateLimitProof', () => {
  it('subject é HMAC-SHA256 hex do bucket + partes (o IP nunca vai em claro ao banco)', () => {
    const subject = rateLimitSubject('kiosk_punch:ip', ['203.0.113.7'], KEY);
    expect(subject).toMatch(/^[a-f0-9]{64}$/);
    expect(subject).not.toContain('203');
    expect(subject).toBe(
      createHmac('sha256', Buffer.from(KEY, 'hex')).update('rl-subject-v1|kiosk_punch:ip|203.0.113.7').digest('hex'),
    );
  });

  it('separa buckets e partes (sem colisão por concatenação)', () => {
    const a = rateLimitSubject('kiosk_punch:cpf', ['dev|1', '2'], KEY);
    const b = rateLimitSubject('kiosk_punch:cpf', ['dev', '1|2'], KEY);
    expect(a).not.toBe(b);
    expect(rateLimitSubject('kiosk_punch:ip', ['x'], KEY)).not.toBe(rateLimitSubject('invitation_claim:ip', ['x'], KEY));
  });

  it('prova = HMAC("rate-limit-v1|bucket|subject") conferível pelo Postgres', () => {
    const subject = 'c'.repeat(64);
    expect(signRateLimitProof('invitation_claim:user', subject, KEY)).toBe(
      createHmac('sha256', Buffer.from(KEY, 'hex')).update(`rate-limit-v1|invitation_claim:user|${subject}`).digest('hex'),
    );
  });

  it('rejeita bucket desconhecido, subject malformado e chave inválida', () => {
    expect(() => rateLimitSubject('login' as never, ['x'], KEY)).toThrow();
    expect(() => signRateLimitProof('kiosk_punch:ip', 'xyz', KEY)).toThrow();
    expect(() => rateLimitSubject('kiosk_punch:ip', ['x'], 'curta')).toThrow();
  });

  it('expõe os 5 buckets aprovados', () => {
    expect([...RATE_LIMIT_BUCKETS].sort()).toEqual([
      'invitation_claim:ip',
      'invitation_claim:user',
      'kiosk_punch:cpf',
      'kiosk_punch:device',
      'kiosk_punch:ip',
    ]);
  });
});
