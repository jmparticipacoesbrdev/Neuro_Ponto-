import 'server-only';
import { resolveDaySchedule } from './schedule';
import { diffCalendarDays, parseIsoDateToUtcDayNumber } from './timezone';
import type { WorkSchedule } from './types';

export interface VacationCycle {
  acquisitionStart: string;
  acquisitionEnd: string;
  concessionLimit: string;
}

export interface ExistingVacationPeriod {
  startDate: string;
  endDate: string;
  daysCount: number;
  abonoPecuniarioDays: number;
}

export interface ValidateVacationInput {
  acquisitionStart: string;
  acquisitionEnd: string;
  requestDate: string; // YYYY-MM-DD
  startDate: string;
  endDate: string;
  entitledDays: number;
  abonoPecuniarioDays: number;
  existingRequests: ExistingVacationPeriod[];
  schedule: WorkSchedule;
  holidays: string[]; // Feriados da organizacao + feriados estaduais/municipais da filial
}

export interface ValidateVacationResult {
  valid: boolean;
  errorCode?: string;
  message?: string;
  daysCount: number;
  maxAbonoDays: number;
  abonoRequiresEmployerConsent: boolean;
}

/**
 * Art. 130 da CLT: proporcao de dias de ferias conforme faltas injustificadas no periodo aquisitivo.
 */
export function computeEntitledVacationDays(unjustifiedAbsences: number): number {
  if (unjustifiedAbsences <= 5) return 30;
  if (unjustifiedAbsences <= 14) return 24;
  if (unjustifiedAbsences <= 23) return 18;
  if (unjustifiedAbsences <= 32) return 12;
  return 0;
}

function addDaysIso(isoDate: string, days: number): string {
  const dayNum = parseIsoDateToUtcDayNumber(isoDate) + days;
  const d = new Date(dayNum * 86_400_000);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function addYearsIso(isoDate: string, years: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error(`Invalid date: ${isoDate}`);
  const y = Number(match[1]) + years;
  const m = Number(match[2]);
  const d = Number(match[3]);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}

export function computeVacationCycles(
  admissionDate: string,
  asOfDate: string,
): VacationCycle[] {
  const cycles: VacationCycle[] = [];
  let start = admissionDate;
  for (let i = 0; i < 40; i++) {
    const nextStart = addYearsIso(start, 1);
    const end = addDaysIso(nextStart, -1);
    const concessionLimit = addYearsIso(end, 1);
    cycles.push({
      acquisitionStart: start,
      acquisitionEnd: end,
      concessionLimit,
    });
    if (end >= asOfDate) {
      break;
    }
    start = nextStart;
  }
  return cycles;
}

export function validateVacationRequest(
  input: ValidateVacationInput,
): ValidateVacationResult {
  const {
    acquisitionEnd,
    requestDate,
    startDate,
    endDate,
    entitledDays,
    abonoPecuniarioDays,
    existingRequests,
    schedule,
    holidays,
  } = input;

  const daysCount = diffCalendarDays(endDate, startDate) + 1;
  const maxAbonoDays = Math.floor(entitledDays / 3);
  const abonoDeadline = addDaysIso(acquisitionEnd, -15);
  const abonoRequiresEmployerConsent =
    abonoPecuniarioDays > 0 && requestDate > abonoDeadline;

  const fail = (errorCode: string, message: string): ValidateVacationResult => ({
    valid: false,
    errorCode,
    message,
    daysCount,
    maxAbonoDays,
    abonoRequiresEmployerConsent,
  });

  if (![12, 18, 24, 30].includes(entitledDays)) {
    return fail('INVALID_ENTITLED_DAYS', 'Direito de ferias invalido (Art. 130 CLT).');
  }

  if (daysCount < 5) {
    return fail('VACATION_MIN_5_DAYS', 'Cada parcela de ferias deve ter no minimo 5 dias (Art. 134 §1º CLT).');
  }

  if (abonoPecuniarioDays < 0 || abonoPecuniarioDays > maxAbonoDays) {
    return fail(
      'ABONO_EXCEEDS_ONE_THIRD',
      `Abono pecuniario nao pode exceder 1/3 do direito (${maxAbonoDays} dias — Art. 143 CLT).`,
    );
  }

  // Art. 134 §3º: proibido iniciar no dia ou nos 2 dias que antecedem DSR ou feriado (org ou filial)
  const holidaySet = new Set(holidays);
  for (const offset of [0, 1, 2]) {
    const checkDate = addDaysIso(startDate, offset);
    const resolved = resolveDaySchedule(checkDate, schedule, holidaySet.has(checkDate));
    if (!resolved.isWorkDay) {
      return fail(
        'VACATION_START_BEFORE_REST_FORBIDDEN',
        `Ferias nao podem iniciar em ou nos 2 dias anteriores a DSR/feriado (${checkDate} — Art. 134 §3º CLT).`,
      );
    }
  }

  // Sem sobreposicao
  for (const existing of existingRequests) {
    if (existing.startDate <= endDate && existing.endDate >= startDate) {
      return fail('VACATION_OVERLAP', 'Datas sobrepoem outra solicitacao de ferias.');
    }
  }

  if (existingRequests.length >= 3) {
    return fail('VACATION_MAX_3_SPLITS', 'Limite maximo de 3 parcelas por periodo aquisitivo.');
  }

  const usedDays = existingRequests.reduce((acc, r) => acc + r.daysCount, 0);
  const usedAbono = existingRequests.reduce((acc, r) => acc + r.abonoPecuniarioDays, 0);
  const totalAbono = usedAbono + abonoPecuniarioDays;

  if (totalAbono > maxAbonoDays) {
    return fail(
      'ABONO_EXCEEDS_ONE_THIRD',
      `Soma de abono pecuniario excede 1/3 do direito (${maxAbonoDays} dias).`,
    );
  }

  if (usedDays + daysCount + totalAbono > entitledDays) {
    return fail('VACATION_INSUFFICIENT_BALANCE', 'Saldo insuficiente no periodo aquisitivo.');
  }

  const remainingAfter = entitledDays - (usedDays + daysCount + totalAbono);
  const hasAtLeast14 =
    daysCount >= 14 || existingRequests.some((r) => r.daysCount >= 14);

  if (entitledDays - totalAbono >= 14 && !hasAtLeast14) {
    if (existingRequests.length + 1 === 3 || remainingAfter < 14) {
      return fail(
        'VACATION_SPLIT_RULE_VIOLATION',
        'Ao menos uma parcela deve ter no minimo 14 dias (Art. 134 §1º CLT).',
      );
    }
  }

  if (remainingAfter > 0 && remainingAfter < 5) {
    return fail(
      'VACATION_SPLIT_RULE_VIOLATION',
      `Saldo remanescente (${remainingAfter} dias) ficaria abaixo do minimo legal de 5 dias.`,
    );
  }

  return {
    valid: true,
    daysCount,
    maxAbonoDays,
    abonoRequiresEmployerConsent,
  };
}
