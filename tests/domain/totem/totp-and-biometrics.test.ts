import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildTotemQrPayload,
  decryptTextAes256Gcm,
  encryptTextAes256Gcm,
  generateTotemDeviceKey,
  generateTotpCode,
  generateTotpSecret,
  hashTotemDeviceKey,
  parseTotemQrPayload,
  signTotemCredsProof,
  signTotemDeviceProof,
  signTotemFailureProof,
  signTotemIdProof,
  signTotemPunchProof,
  signTotemTotpClaimProof,
  verifyTotpCode,
} from '@/domain/totem/totp';
import {
  BIOMETRIC_MATCH_THRESHOLD,
  CURRENT_BIOMETRIC_TERM_TEXT,
  CURRENT_BIOMETRIC_TERM_VERSION,
  computeBiometricTermHash,
  cosineSimilarity,
  decryptEmbedding,
  encryptEmbedding,
  hashTotemPin,
  verifyEmbeddingMatch,
  verifyTotemPin,
} from '@/domain/totem/biometrics';

const TEST_ENCRYPTION_KEY = 'a'.repeat(64);
const OTHER_ENCRYPTION_KEY = 'b'.repeat(64);
const TEST_HMAC_KEY = '0123456789abcdef'.repeat(4);

describe('Domínio Totem — TOTP RFC 6238, AES-256-GCM e Provas HMAC', () => {
  it('gera e valida TOTP de 6 dígitos com janelas de 15s e 30s e tolerância [-1, 0, +1]', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[a-f0-9]{64}$/);

    const t0 = Date.UTC(2026, 11, 16, 12, 0, 10); // 10s into 30s bucket
    const generated30 = generateTotpCode(secret, t0, 30);
    expect(generated30.code).toMatch(/^\d{6}$/);
    expect(generated30.expiresInSeconds).toBe(20);
    expect(generated30.stepSeconds).toBe(30);

    // Exatamente no mesmo bucket
    expect(verifyTotpCode(secret, generated30.code, t0, 30)).toEqual({
      valid: true,
      matchedCounter: generated30.counter,
    });

    // Drift de +1 step (30s depois) ainda aceito pela janela [-1, 0, +1]
    expect(verifyTotpCode(secret, generated30.code, t0 + 30_000, 30).valid).toBe(true);
    // Drift de -1 step (30s antes) ainda aceito
    expect(verifyTotpCode(secret, generated30.code, t0 - 30_000, 30).valid).toBe(true);
    // Drift de +2 steps (60s depois) rejeitado
    expect(verifyTotpCode(secret, generated30.code, t0 + 60_000, 30)).toEqual({
      valid: false,
      matchedCounter: null,
    });

    // Código errado ou malformado rejeitado
    expect(verifyTotpCode(secret, 'abcdef', t0, 30).valid).toBe(false);
    expect(verifyTotpCode(secret, '12345', t0, 30).valid).toBe(false);

    // Step de 15s
    const generated15 = generateTotpCode(secret, t0, 15);
    expect(generated15.expiresInSeconds).toBe(5);
    expect(verifyTotpCode(secret, generated15.code, t0, 15).valid).toBe(true);
    expect(verifyTotpCode(secret, generated15.code, t0 + 30_000, 15).valid).toBe(false);
  });

  it('produz código determinístico conhecido pelo RFC 6238 SHA-1', () => {
    // RFC 6238 Appendix B test vector for SHA-1: secret = "12345678901234567890" (ASCII -> hex)
    const rfcSecretHex = Buffer.from('12345678901234567890', 'ascii').toString('hex');
    // T = 59s -> counter = 1 -> 8-digit = 94287082 -> 6-digit = 287082
    const res = generateTotpCode(rfcSecretHex, 59_000, 30);
    expect(res.code).toBe('287082');
  });

  it('monta e faz parse do payload QR do Totem com segurança', () => {
    const deviceId = '11111111-2222-4333-8444-555555555555';
    const payload = buildTotemQrPayload(deviceId, '042819');
    expect(payload).toBe(`neuroponto:totem:v1:${deviceId}:042819`);

    expect(parseTotemQrPayload(payload)).toEqual({
      deviceId,
      code: '042819',
    });

    expect(parseTotemQrPayload('invalid:payload')).toBeNull();
    expect(parseTotemQrPayload(`neuroponto:totem:v1:not-a-uuid:042819`)).toBeNull();
    expect(parseTotemQrPayload(`neuroponto:totem:v1:${deviceId}:123`)).toBeNull();
  });

  it('gera chave de dispositivo e hash SHA-256 determinístico', () => {
    const key = generateTotemDeviceKey();
    expect(key.length).toBeGreaterThanOrEqual(40);
    const h1 = hashTotemDeviceKey(key);
    const h2 = hashTotemDeviceKey(key);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);
  });

  it('criptografa e descriptografa segredo TOTP com AES-256-GCM e rejeita adulteração', () => {
    const secret = generateTotpSecret();
    const encrypted = encryptTextAes256Gcm(secret, TEST_ENCRYPTION_KEY);
    expect(encrypted).not.toContain(secret);
    expect(decryptTextAes256Gcm(encrypted, TEST_ENCRYPTION_KEY)).toBe(secret);

    // Chave incorreta falha
    expect(() => decryptTextAes256Gcm(encrypted, OTHER_ENCRYPTION_KEY)).toThrow();

    // Adulteração do ciphertext falha na verificação do authTag
    const parts = encrypted.split(':');
    const tampered = [parts[0], parts[1], parts[2], 'ff' + (parts[3] ?? '').slice(2)].join(':');
    expect(() => decryptTextAes256Gcm(tampered, TEST_ENCRYPTION_KEY)).toThrow();
  });

  it('gera provas HMAC idênticas às fórmulas SQL da migração 0007', () => {
    const expected = (msg: string) =>
      createHmac('sha256', Buffer.from(TEST_HMAC_KEY, 'hex')).update(msg, 'utf8').digest('hex');

    const deviceKeyHash = 'c'.repeat(64);
    const deviceId = '11111111-2222-4333-8444-555555555555';
    const employeeId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const idempotencyKey = '99999999-8888-4777-8666-555555555555';

    expect(signTotemDeviceProof(deviceKeyHash, TEST_HMAC_KEY)).toBe(
      expected(`totem-device-v1|${deviceKeyHash}`),
    );
    expect(signTotemIdProof(deviceId, TEST_HMAC_KEY)).toBe(expected(`totem-id-v1|${deviceId}`));
    expect(signTotemCredsProof(deviceId, '123.456.789-09', TEST_HMAC_KEY)).toBe(
      expected(`totem-creds-v1|${deviceId}|12345678909`),
    );
    expect(
      signTotemPunchProof(
        {
          totemDeviceId: deviceId,
          employeeId,
          idempotencyKey,
          verificationMethod: 'TOTEM_QR_TOTP',
        },
        TEST_HMAC_KEY,
      ),
    ).toBe(
      expected(`totem-punch-v1|${deviceId}|${employeeId}|${idempotencyKey}|TOTEM_QR_TOTP`),
    );
  });

  it('gera a prova HMAC de resgate do código TOTP idêntica à fórmula SQL da migração 0011', () => {
    const expected = (msg: string) =>
      createHmac('sha256', Buffer.from(TEST_HMAC_KEY, 'hex')).update(msg, 'utf8').digest('hex');
    const deviceId = '11111111-2222-4333-8444-555555555555';
    const employeeId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const idempotencyKey = '99999999-8888-4777-8666-555555555555';

    expect(
      signTotemTotpClaimProof(
        { totemDeviceId: deviceId, employeeId, totpCounter: 59_123_456, idempotencyKey },
        TEST_HMAC_KEY,
      ),
    ).toBe(expected(`totem-totp-v1|${deviceId}|${employeeId}|59123456|${idempotencyKey}`));
    expect(() =>
      signTotemTotpClaimProof(
        { totemDeviceId: deviceId, employeeId, totpCounter: -1, idempotencyKey },
        TEST_HMAC_KEY,
      ),
    ).toThrow();
  });

  it('gera a prova HMAC de falha de credencial do kiosk idêntica à fórmula SQL da migração 0009', () => {
    const expected = (msg: string) =>
      createHmac('sha256', Buffer.from(TEST_HMAC_KEY, 'hex')).update(msg, 'utf8').digest('hex');
    const deviceId = '11111111-2222-4333-8444-555555555555';

    expect(signTotemFailureProof(deviceId, '123.456.789-09', TEST_HMAC_KEY)).toBe(
      expected(`totem-fail-v1|${deviceId}|12345678909`),
    );
    expect(signTotemFailureProof(deviceId, '123.456.789-09', TEST_HMAC_KEY)).not.toBe(
      signTotemCredsProof(deviceId, '123.456.789-09', TEST_HMAC_KEY),
    );
  });
});

describe('Domínio Biometria LGPD — Embeddings AES-256-GCM, Similaridade e PIN Kiosk', () => {
  it('criptografa e descriptografa vetor facial (Float32) em AES-256-GCM e rejeita adulteração', () => {
    const embedding = Array.from({ length: 128 }, (_, i) => Math.sin(i + 1));
    const sealed = encryptEmbedding(embedding, TEST_ENCRYPTION_KEY);

    expect(sealed.dim).toBe(128);
    expect(sealed.iv).toMatch(/^[a-f0-9]{24}$/);
    expect(sealed.authTag).toMatch(/^[a-f0-9]{32}$/);

    const restored = decryptEmbedding(sealed, TEST_ENCRYPTION_KEY);
    expect(restored.length).toBe(128);
    for (let i = 0; i < 128; i++) {
      expect(restored[i]!).toBeCloseTo(embedding[i]!, 5);
    }

    // Chave errada ou tag adulterada falha
    expect(() => decryptEmbedding(sealed, OTHER_ENCRYPTION_KEY)).toThrow();
    expect(() =>
      decryptEmbedding({ ...sealed, authTag: '0'.repeat(32) }, TEST_ENCRYPTION_KEY),
    ).toThrow();
  });

  it('rejeita embeddings com dimensão fora do intervalo [64, 2048] ou valores não finitos', () => {
    expect(() => encryptEmbedding([1, 2, 3], TEST_ENCRYPTION_KEY)).toThrow();
    const withNaN = Array.from({ length: 64 }, () => 0.5);
    withNaN[10] = Number.NaN;
    expect(() => encryptEmbedding(withNaN, TEST_ENCRYPTION_KEY)).toThrow();
  });

  it('calcula similaridade de cosseno e aprova/reprova matching facial contra limiar 0.80', () => {
    const base = Array.from({ length: 128 }, (_, i) => (i % 2 === 0 ? 0.8 : -0.3));
    const closeMatch = base.map((v, i) => v + (i % 3 === 0 ? 0.05 : -0.02));
    const impostor = base.map((v) => -v);

    expect(cosineSimilarity(base, base)).toBeCloseTo(1, 6);
    expect(cosineSimilarity(base, impostor)).toBeCloseTo(-1, 6);

    const ok = verifyEmbeddingMatch(closeMatch, base);
    expect(ok.matched).toBe(true);
    expect(ok.similarity).toBeGreaterThan(BIOMETRIC_MATCH_THRESHOLD);

    const rejected = verifyEmbeddingMatch(impostor, base);
    expect(rejected.matched).toBe(false);
    expect(rejected.similarity).toBeLessThan(BIOMETRIC_MATCH_THRESHOLD);

    // Dimensões diferentes ou vetor nulo falham
    expect(() => cosineSimilarity(base, base.slice(0, 64))).toThrow();
    expect(() => cosineSimilarity(Array(64).fill(0), Array(64).fill(1))).toThrow();
  });

  it('gera hash determinístico SHA-256 do termo de consentimento LGPD', () => {
    expect(CURRENT_BIOMETRIC_TERM_VERSION.length).toBeGreaterThanOrEqual(2);
    expect(CURRENT_BIOMETRIC_TERM_TEXT.toLowerCase()).toContain('lgpd');
    const hash = computeBiometricTermHash(CURRENT_BIOMETRIC_TERM_TEXT);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).toBe(computeBiometricTermHash(CURRENT_BIOMETRIC_TERM_TEXT));
  });

  it('gera e verifica PIN de 6 dígitos com scrypt + salt aleatório e timingSafeEqual', () => {
    const h1 = hashTotemPin('482910');
    const h2 = hashTotemPin('482910');
    expect(h1).not.toBe(h2); // salt aleatório diferente
    expect(verifyTotemPin('482910', h1)).toBe(true);
    expect(verifyTotemPin('482910', h2)).toBe(true);
    expect(verifyTotemPin('000000', h1)).toBe(false);
    expect(verifyTotemPin('48291', h1)).toBe(false);
    expect(verifyTotemPin('482910', 'malformed-hash')).toBe(false);

    expect(() => hashTotemPin('12345')).toThrow();
    expect(() => hashTotemPin('12345a')).toThrow();
  });
});
