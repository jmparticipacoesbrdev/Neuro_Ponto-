import 'server-only';
import { calculateOnCallStandby, type OnCallShiftWindow } from '../clt/on-call';
import { toRelativeMinuteInTimeZone } from '../clt/timezone';
import type { ApprovedAdjustment, DailyCalculationResult, PunchEvent } from '../clt/types';

// First instant of the local date, including zones with a skipped midnight.
function boundary(date: string, zone: string) {
  let lo = Date.parse(date + 'T00:00:00Z') - 86400000;
  let hi = lo + 172800000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (toRelativeMinuteInTimeZone(new Date(mid).toISOString(), date, zone).relativeMinute < 0) lo = mid;
    else hi = mid;
  }
  return hi;
}

export function monthlyOnCall(
  timeZone: string, start: string, end: string, shifts: OnCallShiftWindow[],
  days: Pick<DailyCalculationResult, 'pairs'>[], punches: PunchEvent[], adjustments: ApprovedAdjustment[],
) {
  const times = new Map(punches.map(p => [p.id, p.punchedAtUtc]));
  for (const a of adjustments) {
    if (a.adjustmentType === 'INCLUDE_PUNCH') times.set('adj:' + a.id, a.requestedPunchedAtUtc);
  }
  const workedIntervals = days.flatMap(day => day.pairs.map(pair => {
    const startUtc = times.get(pair.entryPunchId);
    const endUtc = times.get(pair.exitPunchId);
    if (!startUtc || !endUtc) throw new Error('Par de batidas incompleto');
    return { startUtc, endUtc };
  })).sort((a,b) => Date.parse(a.startUtc) - Date.parse(b.startUtc));
  // Overnight work can appear in adjacent daily calculations. Count its intersection once.
  const merged: typeof workedIntervals = [];
  for (const interval of workedIntervals) {
    const prev = merged.at(-1);
    if (!prev || Date.parse(prev.endUtc) < Date.parse(interval.startUtc)) merged.push(interval);
    else if (Date.parse(prev.endUtc) < Date.parse(interval.endUtc)) prev.endUtc = interval.endUtc;
  }
  const from = boundary(start, timeZone);
  const next = new Date(Date.parse(end + 'T00:00:00Z') + 86400000).toISOString().slice(0,10);
  const until = boundary(next, timeZone);
  const clipped = shifts.flatMap(s => {
    const a = Math.max(from, Date.parse(s.startsAtUtc));
    const b = Math.min(until, Date.parse(s.endsAtUtc));
    return b > a ? [{ id: s.id, startsAtUtc: new Date(a).toISOString(), endsAtUtc: new Date(b).toISOString() }] : [];
  });
  return { shifts: clipped, ...calculateOnCallStandby({ timeZone, shifts: clipped, workedIntervals: merged }) };
}
