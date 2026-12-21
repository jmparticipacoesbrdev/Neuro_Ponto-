import 'server-only';
import { isIP } from 'node:net';

export type CidrParseResult =
  | { ok: true; cidr: string }
  | { ok: false; reason: 'INVALID' | 'TOO_BROAD' };

/** Prefixos mínimos aceitos (espelham branch_networks_prefix_check). */
const MIN_PREFIX = { 4: 16, 6: 32 } as const;

function maskIpv4(ip: string, prefix: number): string {
  const value = ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const net = (value & mask) >>> 0;
  return [24, 16, 8, 0].map((shift) => (net >>> shift) & 0xff).join('.');
}

/**
 * IP público ou faixa da rede da filial ("200.10.20.30", "200.10.20.0/24", "2804:14c::/48").
 * IP sem prefixo vira /32 (IPv4) ou /128 (IPv6); bits de host do IPv4 são zerados.
 */
export function parseBranchCidr(input: string): CidrParseResult {
  const value = input.trim();
  const [ip = '', prefixRaw, ...rest] = value.split('/');
  if (rest.length > 0) return { ok: false, reason: 'INVALID' };
  const family = isIP(ip);
  if (family !== 4 && family !== 6) return { ok: false, reason: 'INVALID' };
  const max = family === 4 ? 32 : 128;
  let prefix = max;
  if (prefixRaw !== undefined) {
    if (!/^\d{1,3}$/.test(prefixRaw)) return { ok: false, reason: 'INVALID' };
    prefix = Number(prefixRaw);
    if (prefix > max) return { ok: false, reason: 'INVALID' };
  }
  if (prefix < MIN_PREFIX[family]) return { ok: false, reason: 'TOO_BROAD' };
  const network = family === 4 ? maskIpv4(ip, prefix) : ip.toLowerCase();
  return { ok: true, cidr: `${network}/${prefix}` };
}
