import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  assertPrivateFileMode,
  generateSigningKeyHex,
  parseKeyHex,
  rekeyEmbedding,
  rekeyTotpSecret,
} from '../../scripts/ops/lib/rekey.mjs';
import {
  decryptEmbedding,
  encryptEmbedding,
} from '@/domain/totem/biometrics';
import { decryptTextAes256Gcm, encryptTextAes256Gcm } from '@/domain/totem/totp';

const OLD = randomBytes(32).toString('hex');
const NEW = randomBytes(32).toString('hex');
const EMBEDDING = Array.from({ length: 128 }, (_, i) => Math.fround(Math.sin(i) * 0.5));

describe('parseKeyHex', () => {
  it('aceita 64 hex com espaços/quebra de linha nas pontas e normaliza para minúsculas', () => {
    expect(parseKeyHex(`  ${OLD.toUpperCase()}\n`, 'X')).toBe(OLD);
  });

  it('aceita o formato NOME=valor de arquivos .env', () => {
    expect(parseKeyHex(`BIOMETRIC_ENCRYPTION_KEY=${OLD}\n`, 'BIOMETRIC_ENCRYPTION_KEY')).toBe(OLD);
  });

  it('rejeita tamanho errado sem ecoar o conteúdo', () => {
    const bad = 'abc123';
    expect(() => parseKeyHex(bad, 'BIOMETRIC_ENCRYPTION_KEY')).toThrow(/BIOMETRIC_ENCRYPTION_KEY/);
    try {
      parseKeyHex(bad, 'K');
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(bad);
    }
  });

  it('rejeita chave trivial (todos os bytes iguais)', () => {
    expect(() => parseKeyHex('0'.repeat(64), 'K')).toThrow(/trivial/);
  });
});

describe('assertPrivateFileMode', () => {
  it('aceita 0600 e 0400', () => {
    expect(() => assertPrivateFileMode(0o100600, 'f')).not.toThrow();
    expect(() => assertPrivateFileMode(0o100400, 'f')).not.toThrow();
  });

  it('rejeita arquivo legível por grupo ou outros', () => {
    expect(() => assertPrivateFileMode(0o100644, 'f')).toThrow(/0600/);
    expect(() => assertPrivateFileMode(0o100640, 'f')).toThrow(/0600/);
  });
});

describe('generateSigningKeyHex', () => {
  it('gera 32 bytes aleatórios em hex, distintos a cada chamada', () => {
    const a = generateSigningKeyHex();
    const b = generateSigningKeyHex();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
});

describe('rekeyTotpSecret', () => {
  it('recifra o formato v1 compatível com o domínio: abre com a nova, falha com a antiga', () => {
    const sealed = encryptTextAes256Gcm('JBSWY3DPEHPK3PXP', OLD);
    const rotated = rekeyTotpSecret(sealed, OLD, NEW);
    expect(rotated).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
    expect(rotated).not.toBe(sealed);
    expect(decryptTextAes256Gcm(rotated, NEW)).toBe('JBSWY3DPEHPK3PXP');
    expect(() => decryptTextAes256Gcm(rotated, OLD)).toThrow();
  });

  it('falha se a chave antiga não abre o valor (nada é devolvido)', () => {
    const sealed = encryptTextAes256Gcm('segredo', NEW);
    expect(() => rekeyTotpSecret(sealed, OLD, NEW)).toThrow();
  });

  it('falha com formato inválido', () => {
    expect(() => rekeyTotpSecret('cifrado-de-teste', OLD, NEW)).toThrow(/formato/i);
  });

  it('detecta adulteração (tag GCM)', () => {
    const sealed = encryptTextAes256Gcm('segredo', OLD);
    const parts = sealed.split(':');
    const ct = parts[3]!;
    parts[3] = (ct[0] === 'a' ? 'b' : 'a') + ct.slice(1);
    expect(() => rekeyTotpSecret(parts.join(':'), OLD, NEW)).toThrow();
  });

  it('recusa chave nova igual à antiga', () => {
    const sealed = encryptTextAes256Gcm('segredo', OLD);
    expect(() => rekeyTotpSecret(sealed, OLD, OLD)).toThrow(/iguais/);
  });
});

describe('rekeyEmbedding', () => {
  it('recifra o embedding compatível com o domínio, preservando os valores Float32', () => {
    const sealed = encryptEmbedding(EMBEDDING, OLD);
    const rotated = rekeyEmbedding(sealed, OLD, NEW);
    expect(rotated.dim).toBe(128);
    expect(rotated.iv).not.toBe(sealed.iv);
    expect(rotated.ciphertext).not.toBe(sealed.ciphertext);
    expect(decryptEmbedding(rotated, NEW)).toEqual(EMBEDDING);
    expect(() => decryptEmbedding(rotated, OLD)).toThrow();
  });

  it('falha se a dimensão declarada não confere com o conteúdo', () => {
    const sealed = encryptEmbedding(EMBEDDING, OLD);
    expect(() => rekeyEmbedding({ ...sealed, dim: 64 }, OLD, NEW)).toThrow(/dimens/i);
  });

  it('falha com IV/tag de tamanho inválido', () => {
    const sealed = encryptEmbedding(EMBEDDING, OLD);
    expect(() => rekeyEmbedding({ ...sealed, iv: 'abcd' }, OLD, NEW)).toThrow(/IV|tag/i);
  });

  it('falha se a chave antiga estiver errada', () => {
    const sealed = encryptEmbedding(EMBEDDING, NEW);
    expect(() => rekeyEmbedding(sealed, OLD, NEW)).toThrow();
  });
});
