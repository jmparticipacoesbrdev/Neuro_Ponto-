import 'server-only';
import { MAX_SHIFT_WINDOW_MINUTES } from '../clt/pairing';
import { toRelativeMinuteInTimeZone } from '../clt/timezone';

// A shift starting in the last minute of the month may continue into the next day.
export function periodEnded(periodEnd: string, timeZone: string, now = new Date()) {
  const local = toRelativeMinuteInTimeZone(now.toISOString(), periodEnd, timeZone);
  return local.relativeMinute >= 1440 + MAX_SHIFT_WINDOW_MINUTES;
}
