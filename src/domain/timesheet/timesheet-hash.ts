import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import { formatUtcIsoMicroseconds } from '@/domain/punch/integrity-hash';

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export interface TimesheetHashInput {
  organizationId: string;
  companyId: string;
  employeeId: string;
  referenceMonth: string;
  totals: unknown;
  snapshot: unknown;
}

export function computeTimesheetHash(input: TimesheetHashInput): string {
  const payload = [
    input.organizationId,
    input.companyId,
    input.employeeId,
    input.referenceMonth,
    canonicalJson(input.totals),
    canonicalJson(input.snapshot),
  ].join('|');

  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export interface TimesheetSignatureHashInput {
  timesheetHash: string;
  signedByUserId: string;
  signedAtUtc: string;
  employeeCpf: string;
}

export function computeTimesheetSignatureHash(input: TimesheetSignatureHashInput): string {
  const normalizedUtc = formatUtcIsoMicroseconds(input.signedAtUtc);
  const payload = [
    input.timesheetHash.trim(),
    input.signedByUserId,
    normalizedUtc,
    input.employeeCpf.trim(),
  ].join('|');

  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function verifyTimesheetSignatureHash(
  input: TimesheetSignatureHashInput,
  expectedHash: string,
): boolean {
  const computed = computeTimesheetSignatureHash(input);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(expectedHash.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
