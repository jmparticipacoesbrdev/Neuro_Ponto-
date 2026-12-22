function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - instant;
}

/** Instante UTC de uma data (AAAA-MM-DD) e hora (HH:MM) civis no fuso informado, e não no do aparelho. */
export function zonedDateTimeToUtcIso(date: string, time: string, timeZone: string): string {
  const civil = Date.parse(`${date}T${time}:00Z`);
  const guess = civil - offsetMs(civil, timeZone);
  // A segunda passada acerta o deslocamento perto de uma virada de horário de verão.
  return new Date(civil - offsetMs(guess, timeZone)).toISOString();
}
