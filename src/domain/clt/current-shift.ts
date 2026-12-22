import { pairShiftPunches } from './pairing';
import { parseTimeToMinutes, toRelativeMinuteInTimeZone } from './timezone';
import type { PunchEvent } from './types';

const MINUTE_MS = 60_000;
const OPEN_SHIFT_MAX_MINUTES = 960; // mesma janela de 16 h do pareamento
const SAME_SHIFT_GAP_MINUTES = 300; // mesmo intervalo que o pareamento aceita dentro do turno
const EARLY_ENTRY_MINUTES = 240;

export interface CurrentShiftInput {
  punches: PunchEvent[];
  now: Date;
  /** Data civil de agora no fuso da filial. */
  todayDate: string;
  timeZone: string;
  entryTime: string | null | undefined;
  exitTime: string | null | undefined;
}

export interface CurrentShift {
  shiftDate: string;
  punchIds: Set<string>;
  /** Batidas a apurar no turno, já sem as que pertencem ao turno anterior. */
  punches: PunchEvent[];
}

export function previousDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * Turno a mostrar agora ao colaborador. Depois da meia-noite, o turno iniciado ontem continua
 * sendo o atual enquanto estiver aberto (ou em intervalo, ou recém-encerrado); as batidas dele
 * nunca aparecem como sendo do dia seguinte.
 */
export function resolveCurrentShift(input: CurrentShiftInput): CurrentShift {
  const { punches, now, todayDate, timeZone, entryTime, exitTime } = input;
  const yesterday = previousDate(todayDate);
  const entry = entryTime ? parseTimeToMinutes(entryTime) : null;
  const exit = exitTime ? parseTimeToMinutes(exitTime) : null;
  const overnight = entry !== null && exit !== null && exit <= entry;

  // Escala noturna: a saída da madrugada de ontem é do turno de anteontem, não o início do de ontem.
  const earliest = overnight ? Math.max(0, entry - EARLY_ENTRY_MINUTES) : 0;
  const minuteFrom = (p: PunchEvent, date: string) =>
    toRelativeMinuteInTimeZone(p.punchedAtUtc, date, p.timeZone ?? timeZone).relativeMinute;

  const candidates = punches.filter((p) => minuteFrom(p, yesterday) >= earliest);
  const previous = pairShiftPunches(candidates, yesterday, timeZone, 1440).shiftPunches;
  const previousIds = new Set(previous.map((p) => p.event.id));

  const first = previous[0];
  const last = previous[previous.length - 1];
  if (first && last) {
    const minutesSince = (epochMs: number) => (now.getTime() - epochMs) / MINUTE_MS;
    const isOpen = previous.length % 2 === 1;
    const crossedMidnight = minuteFrom(last.event, yesterday) >= 1440;
    const isCurrent = isOpen
      ? minutesSince(first.epochMs) <= OPEN_SHIFT_MAX_MINUTES
      : (crossedMidnight || overnight) && minutesSince(last.epochMs) <= SAME_SHIFT_GAP_MINUTES;
    if (isCurrent) {
      return { shiftDate: yesterday, punchIds: previousIds, punches: candidates };
    }
  }

  const remaining = punches.filter((p) => {
    if (previousIds.has(p.id)) return false;
    const minute = minuteFrom(p, todayDate);
    return minute >= 0 && minute < 1440;
  });
  return { shiftDate: todayDate, punchIds: new Set(remaining.map((p) => p.id)), punches: remaining };
}
