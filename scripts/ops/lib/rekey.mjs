// Núcleo puro da rotação de chaves (sem I/O). Formatos idênticos aos de
// src/domain/totem/totp.ts (v1:iv:tag:ct em hex) e src/domain/totem/biometrics.ts
// (Float32 LE cifrado, ciphertext base64, iv/tag hex). Mensagens de erro nunca
// incluem chaves, textos claros ou cifrados.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const HEX_64 = /^[0-9a-f]{64}$/;

export function parseKeyHex(text, label) {
  let value = String(text ?? '').trim();
  const assignment = /^(?:export\s+)?[A-Z_][A-Z0-9_]*\s*=\s*(.*)$/s.exec(value);
  if (assignment) value = assignment[1].trim().replace(/^["']|["']$/g, '');
  value = value.toLowerCase();
  if (!HEX_64.test(value)) {
    throw new Error(`${label}: esperado 64 caracteres hexadecimais (32 bytes).`);
  }
  if (/^(..)\1{31}$/.test(value)) {
    throw new Error(`${label}: chave trivial (bytes repetidos) recusada.`);
  }
  return value;
}

export function assertPrivateFileMode(mode, label) {
  if ((mode & 0o077) !== 0) {
    throw new Error(`${label}: permissões abertas demais; use chmod 0600.`);
  }
}

export function generateSigningKeyHex() {
  return randomBytes(32).toString('hex');
}

function keys(oldKeyHex, newKeyHex) {
  const oldKey = Buffer.from(parseKeyHex(oldKeyHex, 'chave antiga'), 'hex');
  const newKey = Buffer.from(parseKeyHex(newKeyHex, 'chave nova'), 'hex');
  if (oldKey.equals(newKey)) throw new Error('As chaves antiga e nova são iguais.');
  return { oldKey, newKey };
}

function open(key, iv, tag, ciphertext) {
  if (iv.length !== 12 || tag.length !== 16) throw new Error('IV ou tag AES-256-GCM inválido.');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Falha de autenticação AES-256-GCM (chave antiga errada ou dado adulterado).');
  }
}

function seal(key, plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext };
}

// Recifra e confere a ida e volta com a chave nova antes de devolver.
function reseal(oldKey, newKey, iv, tag, ciphertext) {
  const plain = open(oldKey, iv, tag, ciphertext);
  const sealed = seal(newKey, plain);
  const check = open(newKey, sealed.iv, sealed.tag, sealed.ciphertext);
  if (!check.equals(plain)) throw new Error('Verificação pós-recifragem falhou.');
  return { plain, sealed };
}

export function rekeyTotpSecret(encoded, oldKeyHex, newKeyHex) {
  const { oldKey, newKey } = keys(oldKeyHex, newKeyHex);
  const parts = String(encoded ?? '').trim().split(':');
  if (parts.length !== 4 || parts[0] !== 'v1' || parts.slice(1).some((p) => !/^[0-9a-f]*$/i.test(p))) {
    throw new Error('Formato v1 AES-256-GCM inválido.');
  }
  const [, ivHex, tagHex, ctHex] = parts;
  const { sealed } = reseal(oldKey, newKey, Buffer.from(ivHex, 'hex'), Buffer.from(tagHex, 'hex'), Buffer.from(ctHex, 'hex'));
  return `v1:${sealed.iv.toString('hex')}:${sealed.tag.toString('hex')}:${sealed.ciphertext.toString('hex')}`;
}

export function rekeyEmbedding(row, oldKeyHex, newKeyHex) {
  const { oldKey, newKey } = keys(oldKeyHex, newKeyHex);
  const dim = Number(row?.dim);
  if (!Number.isInteger(dim) || dim < 64 || dim > 2048) throw new Error('Dimensão do embedding inválida.');
  const { plain, sealed } = reseal(
    oldKey,
    newKey,
    Buffer.from(String(row.iv ?? ''), 'hex'),
    Buffer.from(String(row.authTag ?? ''), 'hex'),
    Buffer.from(String(row.ciphertext ?? ''), 'base64'),
  );
  if (plain.length !== dim * 4) throw new Error('Dimensão do embedding inconsistente com o conteúdo.');
  return {
    ciphertext: sealed.ciphertext.toString('base64'),
    iv: sealed.iv.toString('hex'),
    authTag: sealed.tag.toString('hex'),
    dim,
  };
}
