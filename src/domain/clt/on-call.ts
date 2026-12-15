import 'server-only';
import { toRelativeMinuteInTimeZone } from './timezone';

export interface OnCallShiftWindow {
  id: string;
  startsAtUtc: string;
  endsAtUtc: string;
}

export interface WorkedInterval {
  startUtc: string;
  endUtc: string;
}

export interface CalculateOnCallInput {
  timeZone: string;
  shifts: OnCallShiftWindow[];
  workedIntervals: WorkedInterval[];
}

export interface CalculateOnCallResult {
  totalScheduledMinutes: number;
  activatedWorkedMinutes: number;
  standbyMinutes: number;
  /** Equivalente remunerado a 1/3 (Art. 244 §2º CLT) — sem adicional noturno sobre a espera */
  standbyEquivalentPayMinutes: number;
  /** Minutos efetivamente acionados dentro da janela 22:00-05:00 */
  activatedNightClockMinutes: number;
  /** Reducao ficta (52m30s -> 1/7) incidente somente sobre acionamentos noturnos */
  activatedNightReductionMinutes: number;
  interjornadaViolated: boolean;
  interjornadaDeficitMinutes: number;
  flags: Array<'INTERJORNADA_VIOLATION'>;
}

const INTERJORNADA_MIN_MINUTES = 660; // 11 horas (Art. 66 CLT)

function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function computeNightMinutesInTimeZone(
  startMs: number,
  endMs: number,
  timeZone: string,
): number {
  if (endMs <= startMs) return 0;

  const startLocal = toRelativeMinuteInTimeZone(
    new Date(startMs).toISOString(),
    new Date(startMs).toISOString().slice(0, 10),
    timeZone,
  );
  const baseDate = startLocal.dateStr;

  const startRel = toRelativeMinuteInTimeZone(
    new Date(startMs).toISOString(),
    baseDate,
    timeZone,
  ).relativeMinute;
  const endRel = toRelativeMinuteInTimeZone(
    new Date(endMs).toISOString(),
    baseDate,
    timeZone,
  ).relativeMinute;

  // Verifica intersecao com janelas noturnas urbanas 22:00-05:00 em dias consecutivos
  const windows: Array<[number, number]> = [
    [0, 300],       // 00:00-05:00 dia 0
    [1320, 1740],   // 22:00 dia 0 - 05:00 dia 1
    [2760, 3180],   // 22:00 dia 1 - 05:00 dia 2
  ];

  let total = 0;
  for (const [wStart, wEnd] of windows) {
    total += Math.max(0, Math.min(endRel, wEnd) - Math.max(startRel, wStart));
  }
  return total;
}

export function calculateOnCallStandby(
  input: CalculateOnCallInput,
): CalculateOnCallResult {
  const { timeZone, shifts, workedIntervals } = input;

  const normalizedWorked = workedIntervals
    .map((w) => ({
      startMs: new Date(w.startUtc).getTime(),
      endMs: new Date(w.endUtc).getTime(),
    }))
    .filter((w) => w.endMs > w.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  let totalScheduledMinutes = 0;
  let activatedWorkedMinutes = 0;
  let activatedNightClockMinutes = 0;
  let maxInterjornadaDeficit = 0;

  for (const shift of shifts) {
    const sStart = new Date(shift.startsAtUtc).getTime();
    const sEnd = new Date(shift.endsAtUtc).getTime();
    if (sEnd <= sStart) continue;

    const shiftMins = Math.round((sEnd - sStart) / 60_000);
    totalScheduledMinutes += shiftMins;

    // Encontra acionamentos (intersecoes de trabalho efetivo dentro da janela de sobreaviso)
    const activationsInShift: Array<{ startMs: number; endMs: number }> = [];
    for (const w of normalizedWorked) {
      const ov = overlapMs(sStart, sEnd, w.startMs, w.endMs);
      if (ov > 0) {
        const actStart = Math.max(sStart, w.startMs);
        const actEnd = Math.min(sEnd, w.endMs);
        activationsInShift.push({ startMs: actStart, endMs: actEnd });
        activatedWorkedMinutes += Math.round(ov / 60_000);
        activatedNightClockMinutes += computeNightMinutesInTimeZone(
          actStart,
          actEnd,
          timeZone,
        );
      }
    }

    // Art. 66 CLT (Interjornada 11h): se houve acionamento durante o sobreaviso,
    // verifica o maior descanso continuo entre o fim do expediente anterior e o inicio do proximo expediente
    if (activationsInShift.length > 0) {
      const prevShift = [...normalizedWorked]
        .reverse()
        .find((w) => w.endMs <= sStart);
      const nextShift = normalizedWorked.find((w) => w.startMs >= sEnd);

      if (prevShift && nextShift) {
        const timeline: Array<{ startMs: number; endMs: number }> = [
          prevShift,
          ...activationsInShift,
          nextShift,
        ].sort((a, b) => a.startMs - b.startMs);

        let longestContinuousRestMinutes = 0;
        for (let i = 0; i < timeline.length - 1; i++) {
          const gapMins = Math.max(
            0,
            Math.round((timeline[i + 1]!.startMs - timeline[i]!.endMs) / 60_000),
          );
          if (gapMins > longestContinuousRestMinutes) {
            longestContinuousRestMinutes = gapMins;
          }
        }

        if (longestContinuousRestMinutes < INTERJORNADA_MIN_MINUTES) {
          const deficit = INTERJORNADA_MIN_MINUTES - longestContinuousRestMinutes;
          if (deficit > maxInterjornadaDeficit) {
            maxInterjornadaDeficit = deficit;
          }
        }
      }
    }
  }

  const standbyMinutes = Math.max(0, totalScheduledMinutes - activatedWorkedMinutes);
  const standbyEquivalentPayMinutes = Math.round(standbyMinutes / 3);
  const activatedNightReductionMinutes = Math.round(activatedNightClockMinutes / 7);
  const interjornadaViolated = maxInterjornadaDeficit > 0;

  return {
    totalScheduledMinutes,
    activatedWorkedMinutes,
    standbyMinutes,
    standbyEquivalentPayMinutes,
    activatedNightClockMinutes,
    activatedNightReductionMinutes,
    interjornadaViolated,
    interjornadaDeficitMinutes: maxInterjornadaDeficit,
    flags: interjornadaViolated ? ['INTERJORNADA_VIOLATION'] : [],
  };
}
