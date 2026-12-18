import type { PunchPair } from './types';

const EARLY_MORNING_NIGHT_START = 0;    // 00:00 do shiftDate
const EARLY_MORNING_NIGHT_END = 300;    // 05:00 do shiftDate
const NIGHT_WINDOW_START = 1320;        // 22:00 do shiftDate
const NIGHT_WINDOW_END = 1740;          // 05:00 do dia seguinte

function overlapMinutes(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  return Math.max(0, end - start);
}

export interface NightShiftInput {
  pairs: PunchPair[];
  nightExtensionEnabled: boolean;
  tolerancePerPunchMinutes: number;
}

export interface NightShiftResult {
  nightClockMinutes: number;
  nightExtensionMinutes: number;
  nightReductionMinutes: number;
}

export function evaluateNightShift(input: NightShiftInput): NightShiftResult {
  const { pairs, nightExtensionEnabled, tolerancePerPunchMinutes } = input;

  if (pairs.length === 0) {
    return {
      nightClockMinutes: 0,
      nightExtensionMinutes: 0,
      nightReductionMinutes: 0,
    };
  }

  let nightClockMinutes = 0;
  let coreNightClockMinutes = 0;

  // A05-01: cada par é avaliado no horário civil do fuso da ENTRADA, com a duração real
  // (a saída pode ter sido gravada em outro fuso). Com o mesmo fuso, frameExit === exitMinute.
  const frameExit = (pair: (typeof pairs)[number]) => pair.entryMinute + pair.durationMinutes;

  for (const pair of pairs) {
    const earlyOverlap = overlapMinutes(
      pair.entryMinute,
      frameExit(pair),
      EARLY_MORNING_NIGHT_START,
      EARLY_MORNING_NIGHT_END,
    );
    const mainOverlap = overlapMinutes(
      pair.entryMinute,
      frameExit(pair),
      NIGHT_WINDOW_START,
      NIGHT_WINDOW_END,
    );
    nightClockMinutes += earlyOverlap + mainOverlap;
    coreNightClockMinutes += mainOverlap;
  }

  let nightExtensionMinutes = 0;
  if (nightExtensionEnabled && coreNightClockMinutes > 0) {
    const firstEntry = pairs[0]!.entryMinute;
    const lastExit = frameExit(pairs[pairs.length - 1]!);

    // Nucleo noturno 22:00-05:00 cumprido pela entrada ate 22:00 (+ tolerancia) e saida final apos 05:00.
    // Intervalos intrajornada no meio nao quebram o direito e nao entram em eligibleNightClockMinutes.
    if (
      firstEntry <= NIGHT_WINDOW_START + tolerancePerPunchMinutes &&
      lastExit > NIGHT_WINDOW_END
    ) {
      for (const pair of pairs) {
        if (frameExit(pair) > NIGHT_WINDOW_END) {
          const extStart = Math.max(pair.entryMinute, NIGHT_WINDOW_END);
          nightExtensionMinutes += Math.max(0, frameExit(pair) - extStart);
        }
      }
    }
  }

  const eligibleNightClockMinutes = nightClockMinutes + nightExtensionMinutes;
  const nightReductionMinutes = Math.round(eligibleNightClockMinutes / 7);

  return {
    nightClockMinutes,
    nightExtensionMinutes,
    nightReductionMinutes,
  };
}
