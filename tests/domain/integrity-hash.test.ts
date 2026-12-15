import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computePunchIntegrityHash,
  formatUtcIsoMicroseconds,
  verifyPunchIntegrityHash,
} from '@/domain/punch/integrity-hash';

describe('formatUtcIsoMicroseconds', () => {
  it('preserves 6-digit microseconds and normalizes Postgres +00:00 and non-UTC offsets to fixed UTC ISO-8601', () => {
    expect(formatUtcIsoMicroseconds('2026-12-15T14:30:05.123456Z')).toBe('2026-12-15T14:30:05.123456Z');
    expect(formatUtcIsoMicroseconds('2026-12-15T14:30:05.12+00:00')).toBe('2026-12-15T14:30:05.120000Z');
    expect(formatUtcIsoMicroseconds('2026-12-15T14:30:05+00:00')).toBe('2026-12-15T14:30:05.000000Z');
    expect(formatUtcIsoMicroseconds('2026-12-15 11:30:05.004567-03:00')).toBe('2026-12-15T14:30:05.004567Z');
  });

  it('throws on invalid timestamp strings', () => {
    expect(() => formatUtcIsoMicroseconds('not-a-timestamp')).toThrow();
  });
});

describe('computePunchIntegrityHash & verifyPunchIntegrityHash', () => {
  const sample = {
    organizationId: '11111111-1111-4111-8111-111111111111',
    companyId: '22222222-2222-4222-8222-222222222222',
    nsr: 42,
    employeeId: '33333333-3333-4333-8333-333333333333',
    employeeCpf: '11144477735',
    punchedAtUtc: '2026-12-15T14:30:05.123456+00:00',
    punchType: null as 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT' | null,
    geofenceStatus: 'INSIDE' as const,
  };

  it('matches the exact canonical SHA-256 payload defined for Postgres', () => {
    const literalCanonicalPayload =
      '11111111-1111-4111-8111-111111111111|' +
      '22222222-2222-4222-8222-222222222222|' +
      '42|' +
      '33333333-3333-4333-8333-333333333333|' +
      '11144477735|' +
      '2026-12-15T14:30:05.123456Z|' +
      '|' +
      'INSIDE';

    const expectedHex = createHash('sha256').update(literalCanonicalPayload, 'utf8').digest('hex');

    const actual = computePunchIntegrityHash(sample);
    expect(actual).toBe(expectedHex);
    expect(actual).toHaveLength(64);
    expect(verifyPunchIntegrityHash(sample, expectedHex)).toBe(true);
    expect(verifyPunchIntegrityHash({ ...sample, nsr: 43 }, expectedHex)).toBe(false);
  });

  it('includes punchType when provided', () => {
    const withType = { ...sample, punchType: 'IN' as const };
    const hashWithout = computePunchIntegrityHash(sample);
    const hashWith = computePunchIntegrityHash(withType);
    expect(hashWith).not.toBe(hashWithout);
  });
});
