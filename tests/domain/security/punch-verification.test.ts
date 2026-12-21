import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  describeMethods,
  effectiveVerificationMethods,
  parseMethodsFromDbMessage,
  signPunchNetworkProof,
} from '@/domain/security/network-proof';
import { parseBranchCidr } from '@/domain/security/cidr';

const KEY = 'ab'.repeat(32);
const USER = '11111111-1111-4111-8111-111111111111';
const IDEM = '22222222-2222-4222-8222-222222222222';

describe('signPunchNetworkProof', () => {
  it('assina o formato conferido por register_punch (punch-network-v1|user|idempotency|ip)', () => {
    const expected = createHmac('sha256', Buffer.from(KEY, 'hex'))
      .update(`punch-network-v1|${USER}|${IDEM}|203.0.113.7`, 'utf8')
      .digest('hex');
    expect(signPunchNetworkProof(USER, IDEM, '203.0.113.7', KEY)).toBe(expected);
  });

  it('a prova muda com o IP, o usuário e a chave de idempotência (não serve para outra batida)', () => {
    const base = signPunchNetworkProof(USER, IDEM, '203.0.113.7', KEY);
    expect(signPunchNetworkProof(USER, IDEM, '203.0.113.8', KEY)).not.toBe(base);
    expect(signPunchNetworkProof(IDEM, IDEM, '203.0.113.7', KEY)).not.toBe(base);
    expect(signPunchNetworkProof(USER, USER, '203.0.113.7', KEY)).not.toBe(base);
  });

  it('recusa chave HMAC fora do formato', () => {
    expect(() => signPunchNetworkProof(USER, IDEM, '203.0.113.7', 'curta')).toThrow();
  });
});

describe('effectiveVerificationMethods', () => {
  it('a exceção do colaborador prevalece sobre a filial', () => {
    expect(effectiveVerificationMethods('STRICT', ['GPS', 'QR'], ['NETWORK'])).toEqual(['NETWORK']);
  });

  it('sem exceção, usa a filial em ordem estável', () => {
    expect(effectiveVerificationMethods('AUDIT', ['QR', 'GPS'], null)).toEqual(['GPS', 'QR']);
  });

  it('modo NONE dispensa a comprovação', () => {
    expect(effectiveVerificationMethods('NONE', ['GPS', 'NETWORK'], ['QR'])).toEqual([]);
  });

  it('filial sem métodos com modo exigente (exceção de modo do colaborador) cai no GPS', () => {
    expect(effectiveVerificationMethods('STRICT', [], null)).toEqual(['GPS']);
  });
});

describe('mensagem de LOCATION_NOT_VERIFIED', () => {
  it('extrai só métodos conhecidos da mensagem do banco', () => {
    expect(parseMethodsFromDbMessage('LOCATION_NOT_VERIFIED: methods=GPS,NETWORK')).toEqual(['GPS', 'NETWORK']);
    expect(parseMethodsFromDbMessage('LOCATION_NOT_VERIFIED: methods=QR,HACK')).toEqual(['QR']);
    expect(parseMethodsFromDbMessage('outra coisa')).toEqual([]);
  });

  it('descreve os métodos em português', () => {
    expect(describeMethods(['GPS'])).toBe('GPS');
    expect(describeMethods(['GPS', 'NETWORK', 'QR'])).toBe('GPS, rede da empresa ou QR Code do totem');
  });
});

describe('parseBranchCidr', () => {
  it('IP sem prefixo vira /32 ou /128', () => {
    expect(parseBranchCidr(' 200.10.20.30 ')).toEqual({ ok: true, cidr: '200.10.20.30/32' });
    expect(parseBranchCidr('2804:14C::1')).toEqual({ ok: true, cidr: '2804:14c::1/128' });
  });

  it('zera os bits de host da faixa IPv4', () => {
    expect(parseBranchCidr('200.10.20.30/24')).toEqual({ ok: true, cidr: '200.10.20.0/24' });
  });

  it('recusa faixas amplas demais', () => {
    expect(parseBranchCidr('0.0.0.0/0')).toEqual({ ok: false, reason: 'TOO_BROAD' });
    expect(parseBranchCidr('10.0.0.0/8')).toEqual({ ok: false, reason: 'TOO_BROAD' });
    expect(parseBranchCidr('2804::/16')).toEqual({ ok: false, reason: 'TOO_BROAD' });
  });

  it('recusa entradas inválidas', () => {
    for (const bad of ['', 'abc', '300.1.1.1', '1.2.3.4/33', '1.2.3.4/x', '1.2.3.4/24/1']) {
      expect(parseBranchCidr(bad)).toEqual({ ok: false, reason: 'INVALID' });
    }
  });
});
