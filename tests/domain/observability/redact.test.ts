import { describe, expect, it } from 'vitest';
import { REDACTED, redact } from '@/lib/redact';

describe('redact — mascaramento de dados sensíveis em logs', () => {
  it('mascara campos sensíveis pelo nome (case-insensitive, aninhados)', () => {
    expect(
      redact({
        cpf: '11144477735',
        pin: '482913',
        password: 'x',
        accessToken: 'abc',
        Authorization: 'Bearer abc',
        cookie: 'sb=1',
        hmacKey: 'k',
        proof: 'p',
        signatureHash: 'h',
        totpCode: '123456',
        nested: { refresh_token: 'r', employeeCpf: '52998224725', ok: 'valor' },
        count: 3,
      }),
    ).toEqual({
      cpf: REDACTED,
      pin: REDACTED,
      password: REDACTED,
      accessToken: REDACTED,
      Authorization: REDACTED,
      cookie: REDACTED,
      hmacKey: REDACTED,
      proof: REDACTED,
      signatureHash: REDACTED,
      totpCode: REDACTED,
      nested: { refresh_token: REDACTED, employeeCpf: REDACTED, ok: 'valor' },
      count: 3,
    });
  });

  it('mascara padrões sensíveis dentro de textos livres', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
    expect(redact(`CPF 111.444.777-35 e 52998224725 ok`)).toBe(`CPF ${REDACTED} e ${REDACTED} ok`);
    expect(redact(`token ${jwt}`)).toBe(`token ${REDACTED}`);
    expect(redact('Authorization: Bearer abc.def-123')).toBe(`Authorization: ${REDACTED}`);
    expect(redact(`key=${'a1'.repeat(32)}`)).toBe(`key=${REDACTED}`);
  });

  it('preserva UUIDs, datas, números curtos e NSR', () => {
    const value = {
      requestId: '3f0e8a52-5b1c-4f7e-9a51-0c6b2f1d2e3a',
      at: '2026-12-16T12:00:00.000Z',
      nsr: '000000123',
      status: 204,
    };
    expect(redact(value)).toEqual(value);
  });

  it('trata Error, arrays, referências circulares e limite de profundidade', () => {
    const circular: Record<string, unknown> = { name: 'a' };
    circular.self = circular;
    expect(redact(circular)).toEqual({ name: 'a', self: '[Circular]' });

    const err = new Error('falha CPF 11144477735');
    expect(redact({ err })).toEqual({
      err: { name: 'Error', message: `falha CPF ${REDACTED}` },
    });

    expect(redact([{ pin: '1' }, 'x'])).toEqual([{ pin: REDACTED }, 'x']);

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 12; i++) deep = { d: deep };
    expect(JSON.stringify(redact(deep))).toContain('[Truncated]');
  });

  it('trunca strings longas', () => {
    const out = redact('x'.repeat(5000)) as string;
    expect(out.length).toBeLessThanOrEqual(2020);
    expect(out.endsWith('…[truncated]')).toBe(true);
  });

  describe('A07-02 — campos biométricos e segredos do totem', () => {
    const MARK = 'MARCADOR_A07';
    const vector = Array.from({ length: 128 }, (_, i) => i / 1000 + 0.123456);

    it('mascara embedding e campos cifrados do modelo por nome', () => {
      const row = {
        embedding: vector,
        embedding_ciphertext: `${MARK}-cipher`,
        embedding_iv: `${MARK}-iv`,
        embedding_auth_tag: `${MARK}-tag`,
        embeddingCiphertext: `${MARK}-camel`,
        totp_secret: `${MARK}-totp`,
        totp_secret_encrypted: `${MARK}-totp-enc`,
        employee_id: 'e-1',
      };
      const out = redact({ row });
      expect(JSON.stringify(out)).not.toContain(MARK);
      expect(JSON.stringify(out)).not.toContain('0.123456');
      expect(out).toEqual({
        row: {
          embedding: REDACTED,
          embedding_ciphertext: REDACTED,
          embedding_iv: REDACTED,
          embedding_auth_tag: REDACTED,
          embeddingCiphertext: REDACTED,
          totp_secret: REDACTED,
          totp_secret_encrypted: REDACTED,
          employee_id: 'e-1',
        },
      });
    });

    it('mascara vetor numérico longo mesmo sob um nome qualquer', () => {
      expect(redact({ features: vector })).toEqual({ features: REDACTED });
      expect(redact({ nested: [vector] })).toEqual({ nested: [REDACTED] });
      expect(redact({ raw: Float32Array.from(vector) })).toEqual({ raw: REDACTED });
      expect(redact({ bytes: Buffer.from('MARCADOR_A07') })).toEqual({ bytes: REDACTED });
      // listas curtas de números (contagens, coordenadas) continuam visíveis
      expect(redact({ coords: [-23.5, -46.6] })).toEqual({ coords: [-23.5, -46.6] });
    });
  });
});
