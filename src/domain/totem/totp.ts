import 'server-only';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export type TotpStepSeconds = 15 | 30;
export type TotemVerificationMethod = 'TOTEM_QR_TOTP' | 'TOTEM_PIN' | 'TOTEM_BIOMETRIC';

export interface TotpGenerationResult {
  code: string;
  counter: number;
  stepSeconds: TotpStepSeconds;
  expiresInSeconds: number;
}

export interface TotpVerificationResult {
  valid: boolean;
  matchedCounter: number | null;
}

export interface ParsedTotemQrPayload {
  deviceId: string;
  code: string;
}

const HEX_64_REGEX = /^[a-f0-9]{64}$/i;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_6_REGEX = /^\d{6}$/;

function assertHexKey32(keyHex: string, label: string): Buffer {
  const clean = keyHex.trim();
  if (!HEX_64_REGEX.test(clean)) {
    throw new Error(`${label} deve ser uma string hexadecimal de 64 caracteres (32 bytes).`);
  }
  return Buffer.from(clean, 'hex');
}

export function generateTotpSecret(): string {
  return randomBytes(32).toString('hex');
}

export function generateTotemDeviceKey(): string {
  return `np_totem_${randomBytes(24).toString('base64url')}`;
}

export function hashTotemDeviceKey(deviceKey: string): string {
  const clean = deviceKey.trim();
  if (clean.length < 16) {
    throw new Error('Chave de dispositivo Totem inválida.');
  }
  return createHash('sha256').update(clean, 'utf8').digest('hex');
}

function computeHotp6(secretBytes: Buffer, counter: number): string {
  const counterBuf = Buffer.alloc(8);
  const bigCounter = BigInt(counter);
  counterBuf.writeBigUInt64BE(bigCounter, 0);

  const hmac = createHmac('sha1', secretBytes).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  const otp = binary % 1_000_000;
  return String(otp).padStart(6, '0');
}

export function generateTotpCode(
  secretHex: string,
  timestampMs: number = Date.now(),
  stepSeconds: TotpStepSeconds = 30,
): TotpGenerationResult {
  if (stepSeconds !== 15 && stepSeconds !== 30) {
    throw new Error('stepSeconds deve ser 15 ou 30.');
  }
  const cleanSecret = secretHex.trim();
  if (!/^[a-f0-9]{20,}$/i.test(cleanSecret) || cleanSecret.length % 2 !== 0) {
    throw new Error('Segredo TOTP hexadecimal inválido.');
  }
  const secretBytes = Buffer.from(cleanSecret, 'hex');
  const unixSeconds = Math.floor(timestampMs / 1000);
  const counter = Math.floor(unixSeconds / stepSeconds);
  const elapsed = ((unixSeconds % stepSeconds) + stepSeconds) % stepSeconds;
  const expiresInSeconds = stepSeconds - elapsed;

  return {
    code: computeHotp6(secretBytes, counter),
    counter,
    stepSeconds,
    expiresInSeconds,
  };
}

export function verifyTotpCode(
  secretHex: string,
  code: string,
  timestampMs: number = Date.now(),
  stepSeconds: TotpStepSeconds = 30,
  window: number = 1,
): TotpVerificationResult {
  const normalizedCode = code.trim();
  if (!CODE_6_REGEX.test(normalizedCode)) {
    return { valid: false, matchedCounter: null };
  }
  const cleanSecret = secretHex.trim();
  if (!/^[a-f0-9]{20,}$/i.test(cleanSecret) || cleanSecret.length % 2 !== 0) {
    return { valid: false, matchedCounter: null };
  }

  const secretBytes = Buffer.from(cleanSecret, 'hex');
  const baseCounter = Math.floor(Math.floor(timestampMs / 1000) / stepSeconds);
  const providedBuf = Buffer.from(normalizedCode, 'utf8');

  for (let delta = -window; delta <= window; delta++) {
    const candidateCounter = baseCounter + delta;
    if (candidateCounter < 0) continue;
    const expected = computeHotp6(secretBytes, candidateCounter);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (timingSafeEqual(providedBuf, expectedBuf)) {
      return { valid: true, matchedCounter: candidateCounter };
    }
  }

  return { valid: false, matchedCounter: null };
}

export function buildTotemQrPayload(deviceId: string, code: string): string {
  const cleanId = deviceId.trim().toLowerCase();
  const cleanCode = code.trim();
  if (!UUID_REGEX.test(cleanId)) {
    throw new Error('deviceId inválido para payload QR.');
  }
  if (!CODE_6_REGEX.test(cleanCode)) {
    throw new Error('Código TOTP de 6 dígitos inválido.');
  }
  return `neuroponto:totem:v1:${cleanId}:${cleanCode}`;
}

export function parseTotemQrPayload(payload: string): ParsedTotemQrPayload | null {
  const parts = payload.trim().split(':');
  if (parts.length !== 5) return null;
  if (parts[0] !== 'neuroponto' || parts[1] !== 'totem' || parts[2] !== 'v1') {
    return null;
  }
  const deviceId = parts[3]!.toLowerCase();
  const code = parts[4]!;
  if (!UUID_REGEX.test(deviceId) || !CODE_6_REGEX.test(code)) {
    return null;
  }
  return { deviceId, code };
}

export function encryptTextAes256Gcm(plaintext: string, keyHex: string): string {
  const key = assertHexKey32(keyHex, 'BIOMETRIC_ENCRYPTION_KEY');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptTextAes256Gcm(encoded: string, keyHex: string): string {
  const key = assertHexKey32(keyHex, 'BIOMETRIC_ENCRYPTION_KEY');
  const parts = encoded.trim().split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Formato criptografado AES-256-GCM inválido.');
  }
  const iv = Buffer.from(parts[1]!, 'hex');
  const authTag = Buffer.from(parts[2]!, 'hex');
  const ciphertext = Buffer.from(parts[3]!, 'hex');
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error('IV ou AuthTag AES-256-GCM inválido.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

function hmacServerProof(payload: string, hmacKeyHex: string): string {
  const key = assertHexKey32(hmacKeyHex, 'CLOSURE_HMAC_KEY');
  return createHmac('sha256', key).update(payload, 'utf8').digest('hex');
}

export function signTotemDeviceProof(deviceKeyHash: string, hmacKeyHex: string): string {
  return hmacServerProof(`totem-device-v1|${deviceKeyHash}`, hmacKeyHex);
}

export function signTotemIdProof(deviceId: string, hmacKeyHex: string): string {
  return hmacServerProof(`totem-id-v1|${deviceId}`, hmacKeyHex);
}

export function signTotemCredsProof(
  deviceId: string,
  cpf: string,
  hmacKeyHex: string,
): string {
  const cleanCpf = cpf.replace(/\D/g, '');
  return hmacServerProof(`totem-creds-v1|${deviceId}|${cleanCpf}`, hmacKeyHex);
}

// Prova para registrar uma falha de PIN/biometria no kiosk (bloqueio progressivo no Postgres).
// Usa o CPF digitado (e nao o employee_id) para contar tambem tentativas com CPF inexistente.
export function signTotemFailureProof(
  deviceId: string,
  cpf: string,
  hmacKeyHex: string,
): string {
  const cleanCpf = cpf.replace(/\D/g, '');
  return hmacServerProof(`totem-fail-v1|${deviceId}|${cleanCpf}`, hmacKeyHex);
}

// Prova para resgatar (uma única vez por colaborador) o contador TOTP validado no servidor.
// O anti-replay vive no Postgres (PK device+colaborador+contador), valendo entre instâncias.
export function signTotemTotpClaimProof(
  input: {
    totemDeviceId: string;
    employeeId: string;
    totpCounter: number;
    idempotencyKey: string;
  },
  hmacKeyHex: string,
): string {
  if (!Number.isSafeInteger(input.totpCounter) || input.totpCounter < 0) {
    throw new Error('Contador TOTP inválido.');
  }
  return hmacServerProof(
    `totem-totp-v1|${input.totemDeviceId}|${input.employeeId}|${input.totpCounter}|${input.idempotencyKey}`,
    hmacKeyHex,
  );
}

export function signTotemPunchProof(
  input: {
    totemDeviceId: string;
    employeeId: string;
    idempotencyKey: string;
    verificationMethod: TotemVerificationMethod;
  },
  hmacKeyHex: string,
): string {
  return hmacServerProof(
    `totem-punch-v1|${input.totemDeviceId}|${input.employeeId}|${input.idempotencyKey}|${input.verificationMethod}`,
    hmacKeyHex,
  );
}
