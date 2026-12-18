// A10-02/A07-01: registro de acessos fora do backup. Lógica pura (sem I/O) para ser testada
// isoladamente. Cada retrato é encadeado pelo hash do anterior e assinado com HMAC-SHA256 por
// uma chave guardada fora do banco; credenciais entram só como impressão HMAC (nunca o hash
// original do PIN nem o template).
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const LEDGER_VERSION = 1;

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function keyBuffer(keyHex) {
  if (typeof keyHex !== 'string' || !/^[0-9a-f]{64}$/i.test(keyHex)) {
    throw new Error('chave do registro de acessos: esperados 64 caracteres hexadecimais.');
  }
  return Buffer.from(keyHex, 'hex');
}

function hmacHex(keyHex, text) {
  return createHmac('sha256', keyBuffer(keyHex)).update(text, 'utf8').digest('hex');
}

/** Impressão HMAC de uma credencial; as partes são separadas sem ambiguidade (prefixo de tamanho). */
export function fingerprint(keyHex, kind, ...parts) {
  const text = [kind, ...parts].map((p) => `${String(p).length}:${String(p)}`).join('|');
  return hmacHex(keyHex, text);
}

function entryBody(entry) {
  return { v: entry.v, seq: entry.seq, taken_at: entry.taken_at, prev: entry.prev, state: entry.state };
}

function entryHash(entry) {
  return createHash('sha256').update(canonicalJson(entryBody(entry)), 'utf8').digest('hex');
}

export function buildLedgerEntry({ prev, seq, takenAt, state }, keyHex) {
  const entry = {
    v: LEDGER_VERSION,
    seq,
    taken_at: new Date(takenAt).toISOString(),
    prev: prev ? prev.hash : null,
    state,
  };
  const hash = entryHash(entry);
  return { ...entry, hash, sig: hmacHex(keyHex, hash) };
}

function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

const tampered = (detail) => ({ ok: false, reason: 'LEDGER_TAMPERED', detail });
const incomplete = (detail) => ({ ok: false, reason: 'LEDGER_INCOMPLETE', detail });

/** Valida assinaturas, elos, sequência e datas. Devolve os retratos ordenados por seq. */
export function verifyChain(entries, keyHex) {
  if (!Array.isArray(entries) || entries.length === 0) return incomplete('nenhum retrato no registro');
  const sorted = [...entries].sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    if (e.v !== LEDGER_VERSION || !Number.isInteger(e.seq) || e.seq < 1) return tampered(`retrato inválido (seq ${e.seq})`);
    if (!sameHex(entryHash(e), e.hash) || !sameHex(hmacHex(keyHex, e.hash), e.sig)) {
      return tampered(`assinatura ou hash não confere (seq ${e.seq})`);
    }
    if (i === 0) {
      if (e.seq === 1 && e.prev !== null) return tampered('primeiro retrato com elo anterior');
      continue;
    }
    const before = sorted[i - 1];
    if (e.seq === before.seq) return tampered(`sequência duplicada (seq ${e.seq})`);
    if (e.seq !== before.seq + 1) return incomplete(`lacuna entre seq ${before.seq} e ${e.seq}`);
    if (e.prev !== before.hash) return tampered(`elo quebrado em seq ${e.seq}`);
    if (!(Date.parse(e.taken_at) > Date.parse(before.taken_at))) return tampered(`data fora de ordem em seq ${e.seq}`);
  }
  return { ok: true, sorted };
}

/**
 * Valida a cadeia e devolve a âncora (último retrato até o backup) e o mais recente, que precisa
 * ser posterior ao backup. Qualquer adulteração recusa; lacunas ou falta de cobertura também.
 */
export function verifyLedger(entries, keyHex, backupAt) {
  const chain = verifyChain(entries, keyHex);
  if (!chain.ok) return chain;
  const { sorted } = chain;
  const backupMs = new Date(backupAt).getTime();
  if (!Number.isFinite(backupMs)) return incomplete('data do backup desconhecida');
  const anchors = sorted.filter((e) => Date.parse(e.taken_at) <= backupMs);
  if (anchors.length === 0) return incomplete('nenhum retrato anterior ao backup');
  const latest = sorted[sorted.length - 1];
  if (!(Date.parse(latest.taken_at) > backupMs)) return incomplete('nenhum retrato posterior ao backup');
  return { ok: true, anchor: anchors[anchors.length - 1], latest };
}

/** Ids cuja credencial restaurada não existe no retrato ou tem impressão diferente. */
export function staleIds(restored, snapshot) {
  return Object.keys(restored).filter((id) => snapshot[id] !== restored[id]);
}
