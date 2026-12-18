/**
 * Mascaramento de dados sensíveis para logs estruturados (LGPD / segredos).
 * Puro e sem dependências: utilizável no Node e no Edge.
 */
export const REDACTED = '[REDACTED]';

const MAX_DEPTH = 8;
const MAX_STRING = 2000;
const MAX_ARRAY = 100;

const SENSITIVE_TOKENS = new Set([
  'cpf',
  'pin',
  'password',
  'passwd',
  'secret',
  'token',
  'authorization',
  'cookie',
  'key',
  'apikey',
  'proof',
  'signature',
  'template',
  'totp',
  'session',
  'jwt',
  // A07-02: modelo biométrico e seus campos cifrados (embedding, embedding_ciphertext,
  // embedding_iv, embedding_auth_tag).
  'embedding',
  'ciphertext',
]);

// A07-02: um vetor de características pode chegar sob qualquer nome.
const MIN_NUMERIC_VECTOR = 64;

function isNumericVector(value: unknown[]): boolean {
  return value.length >= MIN_NUMERIC_VECTOR && value.every((item) => typeof item === 'number');
}

const VALUE_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/=-]+/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\b[a-fA-F0-9]{32,}\b/g,
  /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g,
  /(?<!\d)\d{11}(?!\d)/g,
];

function keyTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isSensitiveKey(key: string): boolean {
  return keyTokens(key).some((t) => SENSITIVE_TOKENS.has(t));
}

function redactString(value: string): string {
  let out = value;
  for (const pattern of VALUE_PATTERNS) out = out.replace(pattern, REDACTED);
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…[truncated]` : out;
}

function walk(value: unknown, depth: number, ancestors: WeakSet<object>): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (value instanceof Date) return value.toISOString();
  // Buffers e arrays tipados (vetores biométricos, bytes cifrados) nunca vão ao log.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return REDACTED;
  if (ancestors.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';

  ancestors.add(value);
  try {
    if (value instanceof Error) {
      return { name: value.name, message: redactString(value.message) };
    }
    if (Array.isArray(value)) {
      if (isNumericVector(value)) return REDACTED;
      return value.slice(0, MAX_ARRAY).map((item) => walk(item, depth + 1, ancestors));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSensitiveKey(k) ? REDACTED : walk(v, depth + 1, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

export function redact(value: unknown): unknown {
  return walk(value, 0, new WeakSet());
}
