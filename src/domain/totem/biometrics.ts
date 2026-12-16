import 'server-only';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

export const BIOMETRIC_MATCH_THRESHOLD = 0.8;
export const MIN_EMBEDDING_DIM = 64;
export const MAX_EMBEDDING_DIM = 2048;

export const CURRENT_BIOMETRIC_TERM_VERSION = 'LGPD-BIO-2026-v1';

export const CURRENT_BIOMETRIC_TERM_TEXT = [
  'TERMO DE CONSENTIMENTO ESPECÍFICO PARA TRATAMENTO DE DADOS BIOMÉTRICOS (LGPD — LEI Nº 13.709/2018, ARTS. 5º II, 11 E 18 VI)',
  '1. Finalidade: Autorizo o tratamento exclusivo do meu template matemático facial (embedding numérico criptografado em AES-256-GCM) para fins estritos de autenticação de registro eletrônico de ponto (REP-P, Portaria MTE nº 671/2021) em dispositivos Totem da empresa.',
  '2. Segurança e Minimização: Nenhuma fotografia bruta é armazenada para fins biométricos; apenas o vetor numérico criptografado é mantido em base isolada com acesso restrito ao servidor.',
  '3. Alternativa Sem Prejuízo: Estou ciente de que a biometria é opcional e posso utilizar livremente o registro via QR Code dinâmico (TOTP) ou CPF + PIN de 6 dígitos.',
  '4. Revogação e Eliminação Imediata (Art. 18, VI): Posso revogar este consentimento a qualquer momento pelo aplicativo ou RH, acarretando a eliminação física imediata e irreversível do meu template biométrico.',
].join('\n\n');

export interface EncryptedEmbedding {
  ciphertext: string;
  iv: string;
  authTag: string;
  dim: number;
}

export interface EmbeddingMatchResult {
  matched: boolean;
  similarity: number;
  threshold: number;
}

const HEX_64_REGEX = /^[a-f0-9]{64}$/i;
const PIN_6_REGEX = /^\d{6}$/;

function assertEncryptionKey(keyHex: string): Buffer {
  const clean = keyHex.trim();
  if (!HEX_64_REGEX.test(clean)) {
    throw new Error('BIOMETRIC_ENCRYPTION_KEY deve ser uma string hexadecimal de 64 caracteres.');
  }
  return Buffer.from(clean, 'hex');
}

function validateEmbedding(embedding: readonly number[]): void {
  if (
    !Array.isArray(embedding) ||
    embedding.length < MIN_EMBEDDING_DIM ||
    embedding.length > MAX_EMBEDDING_DIM
  ) {
    throw new Error(
      `Embedding biométrico deve ter entre ${MIN_EMBEDDING_DIM} e ${MAX_EMBEDDING_DIM} dimensões.`,
    );
  }
  for (let i = 0; i < embedding.length; i++) {
    if (typeof embedding[i] !== 'number' || !Number.isFinite(embedding[i])) {
      throw new Error('Embedding biométrico contém valores inválidos (NaN/Infinity).');
    }
  }
}

export function encryptEmbedding(
  embedding: readonly number[],
  keyHex: string,
): EncryptedEmbedding {
  validateEmbedding(embedding);
  const key = assertEncryptionKey(keyHex);
  const floatArray = Float32Array.from(embedding);
  const rawBuffer = Buffer.from(floatArray.buffer, floatArray.byteOffset, floatArray.byteLength);

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(rawBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex'),
    dim: embedding.length,
  };
}

export function decryptEmbedding(
  sealed: EncryptedEmbedding,
  keyHex: string,
): number[] {
  const key = assertEncryptionKey(keyHex);
  const iv = Buffer.from(sealed.iv, 'hex');
  const authTag = Buffer.from(sealed.authTag, 'hex');
  const ciphertext = Buffer.from(sealed.ciphertext, 'base64');

  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error('Metadados criptográficos do embedding inválidos.');
  }

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  if (plain.byteLength !== sealed.dim * 4) {
    throw new Error('Dimensão do embedding inconsistente após descriptografia.');
  }

  const out: number[] = new Array(sealed.dim);
  for (let i = 0; i < sealed.dim; i++) {
    out[i] = plain.readFloatLE(i * 4);
  }
  return out;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  validateEmbedding(a);
  validateEmbedding(b);
  if (a.length !== b.length) {
    throw new Error('Embeddings com dimensões divergentes.');
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  if (normA === 0 || normB === 0) {
    throw new Error('Embedding de norma zero não pode ser comparado.');
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function verifyEmbeddingMatch(
  candidate: readonly number[],
  enrolled: readonly number[],
  threshold: number = BIOMETRIC_MATCH_THRESHOLD,
): EmbeddingMatchResult {
  const similarity = cosineSimilarity(candidate, enrolled);
  return {
    matched: similarity >= threshold,
    similarity,
    threshold,
  };
}

export function computeBiometricTermHash(termText: string): string {
  return createHash('sha256').update(termText, 'utf8').digest('hex');
}

export function hashTotemPin(pin: string): string {
  const clean = pin.trim();
  if (!PIN_6_REGEX.test(clean)) {
    throw new Error('O PIN do Totem deve conter exatamente 6 dígitos numéricos.');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(clean, salt, 32).toString('hex');
  return `scrypt$v1$${salt}$${derived}`;
}

export function verifyTotemPin(pin: string, storedHash: string): boolean {
  const clean = pin.trim();
  if (!PIN_6_REGEX.test(clean)) {
    return false;
  }
  const parts = storedHash.trim().split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt' || parts[1] !== 'v1') {
    return false;
  }
  const salt = parts[2]!;
  const expectedHex = parts[3]!;
  if (!/^[a-f0-9]{32}$/i.test(salt) || !/^[a-f0-9]{64}$/i.test(expectedHex)) {
    return false;
  }
  const derived = scryptSync(clean, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  return timingSafeEqual(derived, expected);
}
