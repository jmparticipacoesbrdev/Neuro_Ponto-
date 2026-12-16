// Limitador de janela fixa em memória (por instância), com teto global e memória limitada.
// Uso: proteger endpoints públicos de baixo valor (ex.: /api/csp-report) contra flood de
// logs. Não é controle de segurança: com N instâncias o limite efetivo é N vezes maior.
// Decisões de segurança (PIN, TOTP) usam estado no Postgres.

export interface RateLimitResult {
  allowed: boolean;
  reason?: 'key' | 'global';
  retryAfterSeconds?: number;
  /** true só na primeira rejeição da janela (para registrar um único log de resumo). */
  firstRejectionInWindow?: boolean;
}

interface Window {
  start: number;
  count: number;
  rejected: boolean;
}

const OVERFLOW_KEY = '\u0000overflow';

export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, Window>();
  private global: Window = { start: 0, count: 0, rejected: false };
  private readonly windowMs: number;
  private readonly perKeyLimit: number;
  private readonly globalLimit: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: {
    windowMs: number;
    perKeyLimit: number;
    globalLimit: number;
    maxKeys: number;
    now?: () => number;
  }) {
    this.windowMs = options.windowMs;
    this.perKeyLimit = options.perKeyLimit;
    this.globalLimit = options.globalLimit;
    this.maxKeys = options.maxKeys;
    this.now = options.now ?? Date.now;
  }

  size(): number {
    return this.windows.size;
  }

  hit(rawKey: string): RateLimitResult {
    const t = this.now();
    if (t - this.global.start >= this.windowMs) {
      this.global = { start: t, count: 0, rejected: false };
    }

    const entry = this.entryFor(rawKey, t);
    if (entry.count >= this.perKeyLimit) {
      return this.reject('key', entry, t);
    }
    if (this.global.count >= this.globalLimit) {
      return this.reject('global', this.global, t);
    }
    entry.count += 1;
    this.global.count += 1;
    return { allowed: true };
  }

  private reject(reason: 'key' | 'global', w: Window, t: number): RateLimitResult {
    const first = !w.rejected;
    w.rejected = true;
    return {
      allowed: false,
      reason,
      retryAfterSeconds: Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000)),
      firstRejectionInWindow: first,
    };
  }

  private entryFor(rawKey: string, t: number): Window {
    let key = rawKey;
    let entry = this.windows.get(key);
    if (!entry && this.windows.size >= this.maxKeys) {
      this.sweep(t);
      if (this.windows.size >= this.maxKeys) {
        key = OVERFLOW_KEY;
        entry = this.windows.get(key);
      }
    }
    if (!entry || t - entry.start >= this.windowMs) {
      entry = { start: t, count: 0, rejected: false };
      this.windows.set(key, entry);
    }
    return entry;
  }

  private sweep(t: number): void {
    for (const [k, w] of this.windows) {
      if (t - w.start >= this.windowMs) this.windows.delete(k);
    }
  }
}
