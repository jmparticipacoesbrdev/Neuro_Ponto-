import { describe, expect, it } from 'vitest';
import {
  buildLedgerEntry,
  canonicalJson,
  fingerprint,
  staleIds,
  verifyLedger,
  type LedgerEntry,
} from '../../scripts/ops/lib/access-ledger.mjs';

// A10-02/A07-01: registro de acessos independente do backup. Cada retrato é encadeado pelo
// hash do anterior e assinado (HMAC); a reconciliação só libera com histórico íntegro e
// contínuo desde antes do backup até um retrato posterior a ele.
const KEY = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const state = (n: number) => ({ employees: [{ id: `e${n}`, active: n % 2 === 0 }], pins: { e1: 'f'.repeat(64) } });

function chain(times: string[], key = KEY): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  times.forEach((takenAt, i) => {
    out.push(buildLedgerEntry({ prev: out[i - 1] ?? null, seq: i + 1, takenAt, state: state(i) }, key));
  });
  return out;
}

const T = ['2026-12-01T10:00:00.000Z', '2026-12-01T10:05:00.000Z', '2026-12-01T10:10:00.000Z', '2026-12-01T10:15:00.000Z'];
const BACKUP_AT = new Date('2026-12-01T10:07:00.000Z');

describe('canonicalJson e fingerprint', () => {
  it('independe da ordem das chaves e não expõe o valor de origem', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
    const fp = fingerprint(KEY, 'pin', 'e1', '$argon2id$segredo');
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(fp).not.toContain('segredo');
    expect(fingerprint(KEY, 'pin', 'e1', '$argon2id$segredo')).toBe(fp);
    expect(fingerprint(KEY, 'pin', 'e2', '$argon2id$segredo')).not.toBe(fp);
    expect(fingerprint(OTHER, 'pin', 'e1', '$argon2id$segredo')).not.toBe(fp);
  });
});

describe('verifyLedger', () => {
  it('cadeia íntegra com âncora antes do backup e retrato posterior: devolve o mais recente', () => {
    const entries = chain(T);
    const result = verifyLedger([...entries].reverse(), KEY, BACKUP_AT);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.latest.seq).toBe(4);
      expect(result.anchor.seq).toBe(2);
    }
  });

  it('estado adulterado, hash anterior trocado ou chave errada: LEDGER_TAMPERED', () => {
    const tampered = chain(T);
    tampered[2] = { ...tampered[2]!, state: { employees: [{ id: 'e2', active: true }] } };
    expect(verifyLedger(tampered, KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });

    const relinked = chain(T);
    relinked[3] = buildLedgerEntry({ prev: relinked[1]!, seq: 4, takenAt: T[3]!, state: state(3) }, KEY);
    expect(verifyLedger(relinked, KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });

    expect(verifyLedger(chain(T), OTHER, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });
  });

  it('lacuna na sequência, nenhum retrato após o backup ou sem âncora: LEDGER_INCOMPLETE', () => {
    const entries = chain(T);
    expect(verifyLedger([entries[0]!, entries[1]!, entries[3]!], KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_INCOMPLETE' });
    expect(verifyLedger(entries.slice(0, 2), KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_INCOMPLETE' });
    expect(verifyLedger(entries.slice(2), KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_INCOMPLETE' });
    expect(verifyLedger([], KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_INCOMPLETE' });
  });

  it('sequência duplicada ou data fora de ordem: LEDGER_TAMPERED', () => {
    const entries = chain(T);
    expect(verifyLedger([...entries, entries[3]!], KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });
    const backwards = chain([T[0]!, T[2]!, T[1]!, T[3]!]);
    expect(verifyLedger(backwards, KEY, BACKUP_AT)).toMatchObject({ ok: false, reason: 'LEDGER_TAMPERED' });
  });
});

describe('staleIds', () => {
  it('credencial restaurada ausente ou diferente do retrato é desatualizada', () => {
    expect(staleIds({ a: '1', b: '2', c: '3' }, { a: '1', b: '9' }).sort()).toEqual(['b', 'c']);
    expect(staleIds({}, { a: '1' })).toEqual([]);
  });
});
