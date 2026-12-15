import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';

export type PunchType = 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT';
export type GeofenceStatus = 'INSIDE' | 'OUT_OF_RANGE' | 'NO_LOCATION' | 'NOT_REQUIRED';

export interface PunchIntegrityHashInput {
  organizationId: string;
  companyId: string;
  nsr: number;
  employeeId: string;
  employeeCpf: string;
  punchedAtUtc: string;
  punchType: PunchType | null;
  geofenceStatus: GeofenceStatus;
}

const ISO_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

export function formatUtcIsoMicroseconds(isoTimestamp: string): string {
  const match = ISO_TIMESTAMP_REGEX.exec(isoTimestamp.trim());
  if (!match) {
    throw new Error(`Invalid ISO-8601 timestamp: ${isoTimestamp}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracRaw = match[7] ?? '';
  const tzPart = match[8] ?? 'Z';

  let offsetMinutes = 0;
  if (tzPart !== 'Z') {
    const sign = tzPart[0] === '-' ? -1 : 1;
    const clean = tzPart.slice(1).replace(':', '');
    const offH = Number(clean.slice(0, 2));
    const offM = clean.length === 4 ? Number(clean.slice(2, 4)) : 0;
    offsetMinutes = sign * (offH * 60 + offM);
  }

  const utcMillis = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000;
  const date = new Date(utcMillis);

  const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  const us = fracRaw.padEnd(6, '0').slice(0, 6);

  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}.${us}Z`;
}

export function computePunchIntegrityHash(input: PunchIntegrityHashInput): string {
  const normalizedUtc = formatUtcIsoMicroseconds(input.punchedAtUtc);
  const payload = [
    input.organizationId,
    input.companyId,
    String(input.nsr),
    input.employeeId,
    input.employeeCpf.trim(),
    normalizedUtc,
    input.punchType ?? '',
    input.geofenceStatus,
  ].join('|');

  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function verifyPunchIntegrityHash(
  input: PunchIntegrityHashInput,
  expectedHash: string,
): boolean {
  const computed = computePunchIntegrityHash(input);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(expectedHash.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
