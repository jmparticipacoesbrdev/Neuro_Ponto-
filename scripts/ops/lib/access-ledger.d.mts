export const LEDGER_VERSION: 1;

export interface LedgerEntry {
  v: number;
  seq: number;
  taken_at: string;
  prev: string | null;
  state: unknown;
  hash: string;
  sig: string;
}

export type LedgerVerification =
  | { ok: true; anchor: LedgerEntry; latest: LedgerEntry }
  | { ok: false; reason: 'LEDGER_TAMPERED' | 'LEDGER_INCOMPLETE'; detail: string };

export function canonicalJson(value: unknown): string;
export function fingerprint(keyHex: string, kind: string, ...parts: Array<string | number>): string;
export function buildLedgerEntry(
  input: { prev: LedgerEntry | null; seq: number; takenAt: string | Date; state: unknown },
  keyHex: string,
): LedgerEntry;
export function verifyChain(
  entries: LedgerEntry[],
  keyHex: string,
): { ok: true; sorted: LedgerEntry[] } | { ok: false; reason: 'LEDGER_TAMPERED' | 'LEDGER_INCOMPLETE'; detail: string };
export function verifyLedger(entries: LedgerEntry[], keyHex: string, backupAt: string | Date): LedgerVerification;
export function staleIds(restored: Record<string, string>, snapshot: Record<string, string>): string[];
