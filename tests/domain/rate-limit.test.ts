import { describe, expect, it } from 'vitest';
import { FixedWindowRateLimiter } from '@/lib/rate-limit';

describe('FixedWindowRateLimiter (por chave + teto global)', () => {
  const make = (now: { t: number }) =>
    new FixedWindowRateLimiter({ windowMs: 60_000, perKeyLimit: 3, globalLimit: 5, maxKeys: 4, now: () => now.t });

  it('permite até o limite por chave na janela e devolve retryAfter até o fim da janela', () => {
    const now = { t: 1_000 };
    const rl = make(now);
    expect([rl.hit('a'), rl.hit('a'), rl.hit('a')].every((r) => r.allowed)).toBe(true);
    now.t = 31_000;
    const blocked = rl.hit('a');
    expect(blocked).toEqual({ allowed: false, reason: 'key', retryAfterSeconds: 30, firstRejectionInWindow: true });
    expect(rl.hit('a').firstRejectionInWindow).toBe(false);
    expect(rl.hit('b').allowed).toBe(true);
  });

  it('libera de novo na próxima janela', () => {
    const now = { t: 0 };
    const rl = make(now);
    for (let i = 0; i < 3; i++) rl.hit('a');
    expect(rl.hit('a').allowed).toBe(false);
    now.t = 60_000;
    expect(rl.hit('a').allowed).toBe(true);
  });

  it('aplica o teto global mesmo com chaves diferentes (IP forjado)', () => {
    const now = { t: 0 };
    const rl = make(now);
    for (const k of ['1', '2', '3', '4', '5']) expect(rl.hit(k).allowed).toBe(true);
    expect(rl.hit('6')).toMatchObject({ allowed: false, reason: 'global' });
  });

  it('rejeições não consomem a cota global', () => {
    const now = { t: 0 };
    const rl = make(now);
    for (let i = 0; i < 10; i++) rl.hit('a');
    expect(rl.hit('b').allowed).toBe(true);
    expect(rl.hit('c').allowed).toBe(true);
  });

  it('memória limitada: com maxKeys cheio, chaves novas dividem um balde de transbordo', () => {
    const now = { t: 0 };
    const rl = new FixedWindowRateLimiter({ windowMs: 60_000, perKeyLimit: 2, globalLimit: 100, maxKeys: 2, now: () => now.t });
    rl.hit('a');
    rl.hit('b');
    expect(rl.hit('c').allowed).toBe(true);
    expect(rl.hit('d').allowed).toBe(true);
    expect(rl.hit('e')).toMatchObject({ allowed: false, reason: 'key' });
    expect(rl.size()).toBeLessThanOrEqual(3);
  });
});
