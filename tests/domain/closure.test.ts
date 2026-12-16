import { expect, it } from 'vitest';
import { periodEnded } from '@/domain/timesheet/period';
import { readAll, IncompleteReadError } from '@/infrastructure/repositories/complete-read';
import { evaluateTimeBankMonth } from '@/domain/clt/time-bank';

it('respects the branch timezone and the overnight pairing window', () => {
  const now = new Date('2024-03-01T19:59:59Z');
  expect(periodEnded('2024-02-29', 'America/Campo_Grande', now)).toBe(false);
  expect(periodEnded('2024-02-29', 'America/Sao_Paulo', now)).toBe(true);
  expect(periodEnded('2024-02-29', 'America/Campo_Grande', new Date('2024-03-01T20:00:00Z'))).toBe(true);
});

it('reads all pages even under a lower response cap', async () => {
  const data = Array.from({ length: 1001 }, (_, i) => ({ id: String(i) }));
  expect(await readAll(async (from, to) => ({
    data: data.slice(from, Math.min(to + 1, from + 300)), count: data.length, error: null,
  }))).toEqual(data);
});

it('distinguishes a successful empty response from partial or failed reads', async () => {
  expect(await readAll(async () => ({ data: [], count: 0, error: null }))).toEqual([]);
  for (const page of [
    { data: null, count: null, error: {} },
    { data: [], count: 2, error: null },
    { data: [{ id: 'a' }], count: 2, error: null },
    { data: [{ id: 'b' }], count: 3, error: null },
  ]) {
    await expect(readAll(async from => from ? page : {
      data: [{ id: 'a' }], count: 2, error: null,
    })).rejects.toThrow(IncompleteReadError);
  }
});

it('offsets outstanding deficits before showing available credit lots', () => {
  const result = evaluateTimeBankMonth({
    referenceMonth: '2026-11', periodEnd: '2026-11-30', policy: 'BANK_6M',
    historicalEntries: [{ referenceMonth: '2026-10', entryType: 'DEBIT', minutes: -20, expiresAt: null }],
    overtime50Minutes: 90, overtime100Minutes: 0, deficitMinutes: 30,
  });
  expect(result.closingBalanceMinutes).toBe(40);
  expect(result.openLots[0]?.remainingMinutes).toBe(40);
});

it('splits standby at local midnight and deducts approved activation only once', async () => {
  const { monthlyOnCall } = await import('@/domain/timesheet/monthly-on-call');
  const shift = { id: 's', startsAtUtc: '2026-12-01T02:00:00Z', endsAtUtc: '2026-12-01T06:00:00Z' };
  const pair = { entryPunchId: 'a', exitPunchId: 'adj:b', entryMinute: 1410, exitMinute: 1470, durationMinutes: 60 };
  const summary = (start: string, end: string) => monthlyOnCall('America/Campo_Grande', start, end,
    [shift], [{ pairs: [pair] }, { pairs: [pair] }],
    [{ id: 'a', punchedAtUtc: '2026-12-01T03:30:00Z', punchType: null, geofenceStatus: 'NOT_REQUIRED' }],
    [{ id: 'b', adjustmentType: 'INCLUDE_PUNCH', shiftDate: '2026-11-30',
      requestedPunchedAtUtc: '2026-12-01T04:30:00Z', requestedPunchType: null }]);
  for (const result of [summary('2026-11-01', '2026-11-30'), summary('2026-12-01', '2026-12-31')]) {
    expect(result).toMatchObject({ totalScheduledMinutes: 120, activatedWorkedMinutes: 30,
      standbyMinutes: 90, standbyEquivalentPayMinutes: 30, activatedNightClockMinutes: 30 });
  }
});
