import 'server-only';
import { evaluateIntrajornada } from './intrajornada';
import { evaluateNightShift } from './night-shift';
import { pairShiftPunches } from './pairing';
import { resolveDaySchedule } from './schedule';
import { evaluateBalanceWithTolerance } from './tolerance';
import type {
  CalculateDayInput,
  CalculationFlag,
  DailyCalculationResult,
  DailyStatus,
} from './types';

export function calculateDay(input: CalculateDayInput): DailyCalculationResult {
  const { shiftDate, timeZone, schedule, punches } = input;
  const resolved = resolveDaySchedule(shiftDate, schedule);
  const pairing = pairShiftPunches(
    punches,
    shiftDate,
    timeZone,
    resolved.maxSinglePairMinutes,
  );

  const flags: CalculationFlag[] = [];
  const addFlag = (flag: CalculationFlag) => {
    if (!flags.includes(flag)) {
      flags.push(flag);
    }
  };

  for (const p of pairing.shiftPunches) {
    if (p.event.geofenceStatus === 'OUT_OF_RANGE') {
      addFlag('GEOFENCE_OUT_OF_RANGE');
    } else if (p.event.geofenceStatus === 'NO_LOCATION') {
      addFlag('GEOFENCE_NO_LOCATION');
    }
  }

  if (pairing.shiftPunches.length === 0) {
    const status: DailyStatus = resolved.expectedMinutes === 0 ? 'DAY_OFF' : 'ABSENT';
    return {
      shiftDate,
      status,
      pairs: [],
      unpairedPunchIds: [],
      workedClockMinutes: 0,
      nightClockMinutes: 0,
      nightExtensionMinutes: 0,
      nightReductionMinutes: 0,
      totalComputedMinutes: 0,
      expectedMinutes: resolved.expectedMinutes,
      overtimeMinutes: 0,
      deficitMinutes: resolved.expectedMinutes,
      breakTakenMinutes: 0,
      maxBreakMinutes: 0,
      intrajornadaDeficitMinutes: 0,
      toleranceApplied: false,
      flags,
    };
  }

  if (pairing.unpairedPunchIds.length > 0) {
    addFlag('INCOMPLETE_PUNCHES');
  }

  if (pairing.hasExcessivePairDuration) {
    addFlag('EXCESSIVE_PAIR_DURATION');
  }

  const workedClockMinutes = pairing.pairs.reduce((acc, p) => acc + p.durationMinutes, 0);

  let breakTakenMinutes = 0;
  let maxBreakMinutes = 0;
  for (let i = 0; i < pairing.pairs.length - 1; i++) {
    const current = pairing.pairs[i]!;
    const next = pairing.pairs[i + 1]!;
    const gap = Math.max(0, next.entryMinute - current.exitMinute);
    breakTakenMinutes += gap;
    if (gap > maxBreakMinutes) {
      maxBreakMinutes = gap;
    }
  }

  const intrajornada = evaluateIntrajornada({
    workedClockMinutes,
    maxBreakMinutes,
    resolved,
  });
  if (intrajornada.violated) {
    addFlag('INTRAJORNADA_VIOLATION');
  }

  const night = evaluateNightShift({
    pairs: pairing.pairs,
    nightExtensionEnabled: resolved.nightExtensionEnabled,
    tolerancePerPunchMinutes: schedule.tolerancePerPunchMinutes,
  });

  const totalComputedMinutes = workedClockMinutes + night.nightReductionMinutes;
  const isWorkOnRestDay = resolved.expectedMinutes === 0;
  if (isWorkOnRestDay) {
    addFlag('WORK_ON_REST_DAY');
  }

  const balance = evaluateBalanceWithTolerance({
    schedule,
    resolved,
    pairs: pairing.pairs,
    unpairedCount: pairing.unpairedPunchIds.length,
    breakTakenMinutes,
    totalComputedMinutes,
  });

  const status: DailyStatus =
    pairing.unpairedPunchIds.length > 0 ? 'INCOMPLETE_PUNCHES' : 'OK';

  return {
    shiftDate,
    status,
    pairs: pairing.pairs,
    unpairedPunchIds: pairing.unpairedPunchIds,
    workedClockMinutes,
    nightClockMinutes: night.nightClockMinutes,
    nightExtensionMinutes: night.nightExtensionMinutes,
    nightReductionMinutes: night.nightReductionMinutes,
    totalComputedMinutes,
    expectedMinutes: resolved.expectedMinutes,
    overtimeMinutes: balance.overtimeMinutes,
    deficitMinutes: balance.deficitMinutes,
    breakTakenMinutes,
    maxBreakMinutes,
    intrajornadaDeficitMinutes: intrajornada.intrajornadaDeficitMinutes,
    toleranceApplied: balance.toleranceApplied,
    flags,
  };
}
