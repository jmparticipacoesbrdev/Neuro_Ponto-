import type { ResolvedDaySchedule } from './schedule';

export interface IntrajornadaInput {
  workedClockMinutes: number;
  maxBreakMinutes: number;
  resolved: ResolvedDaySchedule;
}

export interface IntrajornadaResult {
  requiredBreakMinutes: number;
  intrajornadaDeficitMinutes: number;
  violated: boolean;
}

export function evaluateIntrajornada(input: IntrajornadaInput): IntrajornadaResult {
  const { workedClockMinutes, maxBreakMinutes, resolved } = input;

  if (resolved.breakMode12x36 === 'INDEMNIFIED') {
    return {
      requiredBreakMinutes: 0,
      intrajornadaDeficitMinutes: 0,
      violated: false,
    };
  }

  let requiredBreakMinutes = 0;
  if (workedClockMinutes > 360) {
    requiredBreakMinutes = Math.max(30, resolved.minIntrajornadaMinutes);
  } else if (workedClockMinutes > 240) {
    requiredBreakMinutes = 15;
  }

  const intrajornadaDeficitMinutes = Math.max(0, requiredBreakMinutes - maxBreakMinutes);

  return {
    requiredBreakMinutes,
    intrajornadaDeficitMinutes,
    violated: intrajornadaDeficitMinutes > 0,
  };
}
