import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeTimesheetHash,
  computeTimesheetSignatureHash,
  verifyTimesheetSignatureHash,
} from '@/domain/timesheet/timesheet-hash';

describe('Timesheet & Signature SHA-256 hashing', () => {
  it('produces identical canonical timesheet_hash regardless of object key order', () => {
    const h1 = computeTimesheetHash({
      organizationId: '11111111-1111-4111-8111-111111111111',
      companyId: '22222222-2222-4222-8222-222222222222',
      employeeId: '33333333-3333-4333-8333-333333333333',
      referenceMonth: '2026-12',
      totals: { a: 1, b: 2 },
      snapshot: { days: [{ x: 10, y: 20 }] },
    });

    const h2 = computeTimesheetHash({
      organizationId: '11111111-1111-4111-8111-111111111111',
      companyId: '22222222-2222-4222-8222-222222222222',
      employeeId: '33333333-3333-4333-8333-333333333333',
      referenceMonth: '2026-12',
      totals: { b: 2, a: 1 },
      snapshot: { days: [{ y: 20, x: 10 }] },
    });

    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
  });

  it('matches exact Postgres compute_timesheet_signature_hash formula', () => {
    const tsHash = 'a'.repeat(64);
    const userId = '44444444-4444-4444-8444-444444444444';
    const signedAtUtc = '2026-12-31T18:05:12.654321+00:00';
    const cpf = '11144477735';

    const literal = `${tsHash}|${userId}|2026-12-31T18:05:12.654321Z|${cpf}`;
    const expected = createHash('sha256').update(literal, 'utf8').digest('hex');

    const actual = computeTimesheetSignatureHash({
      timesheetHash: tsHash,
      signedByUserId: userId,
      signedAtUtc,
      employeeCpf: cpf,
    });

    expect(actual).toBe(expected);
    expect(
      verifyTimesheetSignatureHash(
        { timesheetHash: tsHash, signedByUserId: userId, signedAtUtc, employeeCpf: cpf },
        expected,
      ),
    ).toBe(true);
    expect(
      verifyTimesheetSignatureHash(
        { timesheetHash: tsHash, signedByUserId: userId, signedAtUtc, employeeCpf: '52998224725' },
        expected,
      ),
    ).toBe(false);
  });
});
