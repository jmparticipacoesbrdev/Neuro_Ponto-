import { describe, expect, it } from 'vitest';
import { zonedDateTimeToUtcIso } from '@/lib/zoned-time';

describe('zonedDateTimeToUtcIso', () => {
  it('usa o fuso da filial, não o do aparelho', () => {
    expect(zonedDateTimeToUtcIso('2026-11-10', '08:00', 'America/Manaus')).toBe('2026-11-10T12:00:00.000Z');
    expect(zonedDateTimeToUtcIso('2026-11-10', '08:00', 'America/Sao_Paulo')).toBe('2026-11-10T11:00:00.000Z');
  });

  it('acerta a virada de dia e de horário de verão', () => {
    expect(zonedDateTimeToUtcIso('2026-12-31', '23:30', 'America/Rio_Branco')).toBe('2027-01-01T04:30:00.000Z');
    // Nova York volta ao horário normal em 01/11/2026 às 02:00.
    expect(zonedDateTimeToUtcIso('2026-11-01', '00:30', 'America/New_York')).toBe('2026-11-01T04:30:00.000Z');
    expect(zonedDateTimeToUtcIso('2026-11-01', '03:00', 'America/New_York')).toBe('2026-11-01T08:00:00.000Z');
  });
});
