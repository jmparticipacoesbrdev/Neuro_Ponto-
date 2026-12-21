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
  PunchEvent,
} from './types';

export function calculateDay(input: CalculateDayInput): DailyCalculationResult {
  const {
    shiftDate,
    timeZone,
    schedule,
    punches,
    adjustments = [],
    isHoliday = false,
    isVacation = false,
    isOutsideEmployment = false,
  } = input;
  const resolved = resolveDaySchedule(shiftDate, schedule, isHoliday || isVacation);

  const dayAdjustments = adjustments.filter((a) => a.shiftDate === shiftDate);

  // 1. Aplicar ajustes aprovados de desconsideracao e inclusao sem mutar o array original
  const disregardTargets = new Set<string>();
  const includedAdjustmentIds: string[] = [];
  const virtualPunches: PunchEvent[] = [];
  let hasFullExcuse = false;
  let partialExcuseBudget = 0;

  for (const adj of dayAdjustments) {
    if (adj.adjustmentType === 'DISREGARD_PUNCH') {
      disregardTargets.add(adj.targetPunchId);
    } else if (adj.adjustmentType === 'INCLUDE_PUNCH') {
      includedAdjustmentIds.push(adj.id);
      virtualPunches.push({
        id: `adj:${adj.id}`,
        punchedAtUtc: adj.requestedPunchedAtUtc,
        punchType: adj.requestedPunchType,
        geofenceStatus: 'NOT_REQUIRED',
        ...(adj.timeZone ? { timeZone: adj.timeZone } : {}),
      });
    } else if (adj.adjustmentType === 'EXCUSED_ABSENCE') {
      if (adj.excusedMinutes === null) {
        hasFullExcuse = true;
      } else {
        partialExcuseBudget += adj.excusedMinutes;
      }
    }
  }

  const disregardedPunchIds: string[] = [];
  const effectivePunches: PunchEvent[] = [];
  for (const p of punches) {
    if (disregardTargets.has(p.id)) {
      disregardedPunchIds.push(p.id);
    } else {
      effectivePunches.push(p);
    }
  }
  effectivePunches.push(...virtualPunches);

  const pairing = pairShiftPunches(
    effectivePunches,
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

  if (
    disregardedPunchIds.length > 0 ||
    includedAdjustmentIds.length > 0 ||
    hasFullExcuse ||
    partialExcuseBudget > 0
  ) {
    addFlag('HAS_ADJUSTMENTS');
  }

  for (const p of pairing.shiftPunches) {
    const verification = p.event.locationVerification;
    // Local comprovado por algum método aceito (ex.: rede da empresa sem GPS): sem alerta.
    if (verification && verification !== 'UNVERIFIED') continue;
    if (p.event.geofenceStatus === 'OUT_OF_RANGE') {
      addFlag('GEOFENCE_OUT_OF_RANGE');
    } else if (p.event.geofenceStatus === 'NO_LOCATION') {
      addFlag('GEOFENCE_NO_LOCATION');
    } else if (verification === 'UNVERIFIED') {
      addFlag('LOCATION_NOT_VERIFIED');
    }
  }

  // D5: dia fora do contrato (antes da admissão ou depois do desligamento). Nada é esperado
  // nem contado; batidas nesse dia são uma inconsistência que bloqueia o fechamento.
  if (isOutsideEmployment) {
    if (pairing.shiftPunches.length > 0) {
      addFlag('PUNCH_OUTSIDE_EMPLOYMENT');
    }
    return {
      shiftDate,
      status: 'NOT_EMPLOYED',
      pairs: pairing.pairs,
      unpairedPunchIds: pairing.unpairedPunchIds,
      disregardedPunchIds,
      includedAdjustmentIds,
      excusedMinutes: 0,
      workedClockMinutes: 0,
      nightClockMinutes: 0,
      nightExtensionMinutes: 0,
      nightReductionMinutes: 0,
      totalComputedMinutes: 0,
      expectedMinutes: 0,
      overtimeMinutes: 0,
      deficitMinutes: 0,
      breakTakenMinutes: 0,
      maxBreakMinutes: 0,
      intrajornadaDeficitMinutes: 0,
      toleranceApplied: false,
      flags,
    };
  }

  // Caso dia de ferias (VACATION): nao gera falta nem hora extra comum; se houver batida, emite flag critica PUNCH_DURING_VACATION
  if (isVacation) {
    const workedDuringVacation = pairing.pairs.reduce((acc, p) => acc + p.durationMinutes, 0);
    if (pairing.shiftPunches.length > 0) {
      addFlag('PUNCH_DURING_VACATION');
    }
    if (pairing.unpairedPunchIds.length > 0) {
      addFlag('INCOMPLETE_PUNCHES');
    }
    return {
      shiftDate,
      status: 'VACATION',
      pairs: pairing.pairs,
      unpairedPunchIds: pairing.unpairedPunchIds,
      disregardedPunchIds,
      includedAdjustmentIds,
      excusedMinutes: 0,
      workedClockMinutes: workedDuringVacation,
      nightClockMinutes: 0,
      nightExtensionMinutes: 0,
      nightReductionMinutes: 0,
      totalComputedMinutes: workedDuringVacation,
      expectedMinutes: 0,
      overtimeMinutes: 0,
      deficitMinutes: 0,
      breakTakenMinutes: 0,
      maxBreakMinutes: 0,
      intrajornadaDeficitMinutes: 0,
      toleranceApplied: false,
      flags,
    };
  }

  // Caso sem batidas efetivas no turno
  if (pairing.shiftPunches.length === 0) {
    if (resolved.expectedMinutes === 0) {
      return {
        shiftDate,
        status: 'DAY_OFF',
        pairs: [],
        unpairedPunchIds: [],
        disregardedPunchIds,
        includedAdjustmentIds,
        excusedMinutes: 0,
        workedClockMinutes: 0,
        nightClockMinutes: 0,
        nightExtensionMinutes: 0,
        nightReductionMinutes: 0,
        totalComputedMinutes: 0,
        expectedMinutes: 0,
        overtimeMinutes: 0,
        deficitMinutes: 0,
        breakTakenMinutes: 0,
        maxBreakMinutes: 0,
        intrajornadaDeficitMinutes: 0,
        toleranceApplied: false,
        flags,
      };
    }

    const rawExcuse = hasFullExcuse ? resolved.expectedMinutes : partialExcuseBudget;
    const excusedMinutes = Math.min(resolved.expectedMinutes, rawExcuse);
    const deficitMinutes = Math.max(0, resolved.expectedMinutes - excusedMinutes);
    const status: DailyStatus = deficitMinutes === 0 && excusedMinutes > 0 ? 'EXCUSED' : 'ABSENT';

    return {
      shiftDate,
      status,
      pairs: [],
      unpairedPunchIds: [],
      disregardedPunchIds,
      includedAdjustmentIds,
      excusedMinutes,
      workedClockMinutes: 0,
      nightClockMinutes: 0,
      nightExtensionMinutes: 0,
      nightReductionMinutes: 0,
      totalComputedMinutes: 0,
      expectedMinutes: resolved.expectedMinutes,
      overtimeMinutes: 0,
      deficitMinutes,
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

  const punchEpochMinute = new Map(pairing.shiftPunches.map((p) => [p.event.id, p.epochMinute]));
  let breakTakenMinutes = 0;
  let maxBreakMinutes = 0;
  for (let i = 0; i < pairing.pairs.length - 1; i++) {
    const current = pairing.pairs[i]!;
    const next = pairing.pairs[i + 1]!;
    // A05-01: intervalo real (UTC), mesmo que as batidas tenham sido gravadas em fusos diferentes.
    const gap = Math.max(
      0,
      (punchEpochMinute.get(next.entryPunchId) ?? next.entryMinute) -
        (punchEpochMinute.get(current.exitPunchId) ?? current.exitMinute),
    );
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

  // Abono (integral ou parcial) abate exclusivamente deficitMinutes — nunca gera hora extra
  const rawExcuseBudget = hasFullExcuse ? balance.deficitMinutes : partialExcuseBudget;
  const excusedMinutes = Math.min(balance.deficitMinutes, rawExcuseBudget);
  const finalDeficitMinutes = Math.max(0, balance.deficitMinutes - excusedMinutes);

  const status: DailyStatus =
    pairing.unpairedPunchIds.length > 0 ? 'INCOMPLETE_PUNCHES' : 'OK';

  return {
    shiftDate,
    status,
    pairs: pairing.pairs,
    unpairedPunchIds: pairing.unpairedPunchIds,
    disregardedPunchIds,
    includedAdjustmentIds,
    excusedMinutes,
    workedClockMinutes,
    nightClockMinutes: night.nightClockMinutes,
    nightExtensionMinutes: night.nightExtensionMinutes,
    nightReductionMinutes: night.nightReductionMinutes,
    totalComputedMinutes,
    expectedMinutes: resolved.expectedMinutes,
    overtimeMinutes: balance.overtimeMinutes,
    deficitMinutes: finalDeficitMinutes,
    breakTakenMinutes,
    maxBreakMinutes,
    intrajornadaDeficitMinutes: intrajornada.intrajornadaDeficitMinutes,
    toleranceApplied: balance.toleranceApplied,
    flags,
  };
}
