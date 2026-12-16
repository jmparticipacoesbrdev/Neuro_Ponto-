export interface SealedEmbedding {
  ciphertext: string;
  iv: string;
  authTag: string;
  dim: number;
}

export function parseKeyHex(text: string, label: string): string;
export function assertPrivateFileMode(mode: number, label: string): void;
export function generateSigningKeyHex(): string;
export function rekeyTotpSecret(encoded: string, oldKeyHex: string, newKeyHex: string): string;
export function rekeyEmbedding(row: SealedEmbedding, oldKeyHex: string, newKeyHex: string): SealedEmbedding;
