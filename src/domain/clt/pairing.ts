import { toRelativeMinuteInTimeZone } from './timezone';
import type { PunchEvent, PunchPair } from './types';

export const MAX_SHIFT_WINDOW_MINUTES = 960; // 16 horas

export interface NormalizedPunch {
  event: PunchEvent;
  epochMs: number;
  relativeMinute: number;
  localDateStr: string;
}

export interface PairingResult {
  shiftPunches: NormalizedPunch[];
  pairs: PunchPair[];
  unpairedPunchIds: string[];
  hasExcessivePairDuration: boolean;
}

export function pairShiftPunches(
  punches: PunchEvent[],
  shiftDate: string,
  timeZone: string,
  maxSinglePairMinutes: number,
): PairingResult {
  const normalized: NormalizedPunch[] = punches
    .map((event) => {
      const epochMs = new Date(event.punchedAtUtc).getTime();
      const local = toRelativeMinuteInTimeZone(event.punchedAtUtc, shiftDate, timeZone);
      return {
        event,
        epochMs,
        relativeMinute: local.relativeMinute,
        localDateStr: local.dateStr,
      };
    })
    .sort((a, b) => a.epochMs - b.epochMs);

  // Seleciona batidas que pertencem ao turno iniciado em shiftDate:
  // - Primeira batida do turno deve ocorrer dentro de shiftDate (relativeMinute in [0, 1439])
  // - Batidas subsequentes dentro da janela de 16h (960 min) da primeira entrada do turno
  //   (permitindo virada de meia-noite em 12x36 e turnos noturnos)
  const firstShiftIndex = normalized.findIndex(
    (p) => p.relativeMinute >= 0 && p.relativeMinute < 1440,
  );

  if (firstShiftIndex === -1) {
    return {
      shiftPunches: [],
      pairs: [],
      unpairedPunchIds: [],
      hasExcessivePairDuration: false,
    };
  }

  const firstMinute = normalized[firstShiftIndex]!.relativeMinute;
  const shiftWindowEnd = Math.max(1439, firstMinute + MAX_SHIFT_WINDOW_MINUTES);

  const shiftPunches: NormalizedPunch[] = [];
  for (let i = firstShiftIndex; i < normalized.length; i++) {
    const current = normalized[i]!;
    if (current.relativeMinute > shiftWindowEnd) {
      break;
    }
    // Se ja passamos da meia-noite e ja fechamos todos os pares anteriores,
    // uma nova entrada na manha seguinte pertence ao proximo shiftDate (nao a este).
    if (current.relativeMinute >= 1440 && shiftPunches.length % 2 === 0) {
      // Verifica se ainda esta dentro de um intervalo plausivel do mesmo turno noturno
      // (ex.: intervalo 01:00-02:00 dentro de um turno 22:00-07:00).
      // Se o gap desde a saida anterior for > 300 min (5h), trata-se de novo turno no dia seguinte.
      const prev = shiftPunches[shiftPunches.length - 1];
      if (prev && current.relativeMinute - prev.relativeMinute > 300) {
        break;
      }
    }
    shiftPunches.push(current);
  }

  const pairs: PunchPair[] = [];
  const unpairedPunchIds: string[] = [];
  let hasExcessivePairDuration = false;

  for (let i = 0; i < shiftPunches.length; i += 2) {
    const entry = shiftPunches[i]!;
    const exit = shiftPunches[i + 1];

    if (!exit) {
      unpairedPunchIds.push(entry.event.id);
      break;
    }

    const durationMinutes = Math.max(0, exit.relativeMinute - entry.relativeMinute);
    if (durationMinutes > maxSinglePairMinutes) {
      hasExcessivePairDuration = true;
    }

    pairs.push({
      entryPunchId: entry.event.id,
      exitPunchId: exit.event.id,
      entryMinute: entry.relativeMinute,
      exitMinute: exit.relativeMinute,
      durationMinutes,
    });
  }

  return {
    shiftPunches,
    pairs,
    unpairedPunchIds,
    hasExcessivePairDuration,
  };
}
