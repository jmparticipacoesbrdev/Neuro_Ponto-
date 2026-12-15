import type { ResolvedDaySchedule } from './schedule';
import type { PunchPair, WorkSchedule } from './types';

export interface ToleranceEvaluationInput {
  schedule: WorkSchedule;
  resolved: ResolvedDaySchedule;
  pairs: PunchPair[];
  unpairedCount: number;
  breakTakenMinutes: number;
  totalComputedMinutes: number;
}

export interface ToleranceEvaluationResult {
  toleranceApplied: boolean;
  overtimeMinutes: number;
  deficitMinutes: number;
}

export function evaluateBalanceWithTolerance(
  input: ToleranceEvaluationInput,
): ToleranceEvaluationResult {
  const {
    schedule,
    resolved,
    pairs,
    unpairedCount,
    breakTakenMinutes,
    totalComputedMinutes,
  } = input;

  const diff = totalComputedMinutes - resolved.expectedMinutes;

  const fullBalance = (): ToleranceEvaluationResult => ({
    toleranceApplied: false,
    overtimeMinutes: diff > 0 ? diff : 0,
    deficitMinutes: diff < 0 ? Math.abs(diff) : 0,
  });

  // Sem tolerancia em dia de folga, jornada incompleta ou sem pares fechados
  if (resolved.expectedMinutes === 0 || unpairedCount > 0 || pairs.length === 0) {
    return fullBalance();
  }

  // Se ja bateu exatamente no esperado, nao houve tolerancia aplicada
  if (diff === 0) {
    return {
      toleranceApplied: false,
      overtimeMinutes: 0,
      deficitMinutes: 0,
    };
  }

  const perPunchLimit = schedule.tolerancePerPunchMinutes;
  const dailyLimit = schedule.toleranceDailyMinutes;

  // Escala flexivel: compara apenas saldo diario total com toleranceDailyMinutes
  if (schedule.scheduleType === 'flexible') {
    if (Math.abs(diff) <= dailyLimit) {
      return {
        toleranceApplied: true,
        overtimeMinutes: 0,
        deficitMinutes: 0,
      };
    }
    return fullBalance();
  }

  // Escalas fixas (5x2, 6x1, 12x36)
  if (
    resolved.scheduledEntryMinute === null ||
    resolved.scheduledExitMinute === null
  ) {
    return fullBalance();
  }

  // Nunca engolir saldo real superior ao limite diario (ex.: acrescimo de hora noturna)
  if (Math.abs(diff) > dailyLimit) {
    return fullBalance();
  }

  const firstPair = pairs[0]!;
  const lastPair = pairs[pairs.length - 1]!;

  const entryDelta = Math.abs(firstPair.entryMinute - resolved.scheduledEntryMinute);
  const exitDelta = Math.abs(lastPair.exitMinute - resolved.scheduledExitMinute);

  const deltas: number[] = [entryDelta, exitDelta];

  if (
    resolved.scheduledBreakStartMinute !== null &&
    resolved.scheduledBreakEndMinute !== null &&
    pairs.length >= 2
  ) {
    const breakStartDelta = Math.abs(
      pairs[0]!.exitMinute - resolved.scheduledBreakStartMinute,
    );
    const breakEndDelta = Math.abs(
      pairs[1]!.entryMinute - resolved.scheduledBreakEndMinute,
    );
    deltas.push(breakStartDelta, breakEndDelta);
  } else if (resolved.expectedBreakMinutes > 0 || breakTakenMinutes > 0) {
    const breakDelta = Math.abs(breakTakenMinutes - resolved.expectedBreakMinutes);
    deltas.push(breakDelta);
  }

  const allWithinPerPunch = deltas.every((d) => d <= perPunchLimit);
  const totalDelta = deltas.reduce((acc, d) => acc + d, 0);

  if (allWithinPerPunch && totalDelta <= dailyLimit) {
    return {
      toleranceApplied: true,
      overtimeMinutes: 0,
      deficitMinutes: 0,
    };
  }

  return fullBalance();
}
