import 'server-only';
import type { PunchPair, WorkSchedule } from '../clt/types';
import { evaluateNightShift } from '../clt/night-shift';
import { resolveDaySchedule } from '../clt/schedule';
import { parseTimeToMinutes } from '../clt/timezone';
import { isValidCpf } from '../validators/cpf';
import {
  check,
  dhPattern,
  field,
  file,
  idType,
  validDate,
  validateEmployer,
  type Employer,
} from './common';

export interface AejMark {
  stamp: string;
  type: 'E' | 'S' | 'D';
  pair: number;
  source: 'O' | 'I';
  reason?: string;
}

export interface Employment {
  cpf: string;
  name: string;
  registration?: string | null;
  schedule: WorkSchedule;
  marks: AejMark[];
  events: { type: '1' | '2' | '3' | '4'; date: string; minutes?: number }[];
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d(:00)?$/;

function hasReferenceHours(s: WorkSchedule) {
  return Boolean(s.entryTime && s.exitTime && HHMM.test(s.entryTime) && HHMM.test(s.exitTime));
}

function hours(s: WorkSchedule) {
  const { breakStartTime: start, breakEndTime: end } = s.config;
  check(Boolean(start) === Boolean(end), 'Intervalo contratual incompleto.');
  const values = [s.entryTime, ...(start && end ? [start, end] : []), s.exitTime];
  return values.map((v) => {
    check(v && HHMM.test(v), 'Informe os horários contratuais da escala.');
    return v.slice(0, 5).replace(':', '');
  });
}

/**
 * A08-02: durJornada do registro 04. A jornada contratual (minutos de relógio, como o
 * cálculo CLT a compara) mais a redução da hora noturna (Art. 73 §1º) dos horários de
 * referência, inclusive prorrogação após as 05h quando a escala a admite. Com intervalo
 * flutuante, considera-se o intervalo fora da faixa noturna sempre que couber.
 */
export function contractualDuration(s: WorkSchedule): number {
  check(hasReferenceHours(s), 'Informe os horários contratuais da escala.');
  const day = resolveDaySchedule('2000-01-03', {
    ...s,
    // Só interessa a jornada de um dia trabalhado; a âncora da 12x36 não altera a duração.
    config: { ...s.config, anchorDate: '2000-01-03', workDays: [1] },
  });
  const expected = day.expectedMinutes;
  const entry = parseTimeToMinutes(s.entryTime!);
  const rawExit = parseTimeToMinutes(s.exitTime!);
  const exit = rawExit <= entry ? rawExit + 1440 : rawExit;
  const pair = (a: number, b: number): PunchPair => ({
    entryPunchId: '',
    exitPunchId: '',
    entryMinute: a,
    exitMinute: b,
    durationMinutes: Math.max(0, b - a),
  });
  const fixedBreak = day.scheduledBreakStartMinute !== null && day.scheduledBreakEndMinute !== null;
  const pairs = fixedBreak
    ? [pair(entry, day.scheduledBreakStartMinute!), pair(day.scheduledBreakEndMinute!, exit)]
    : [pair(entry, exit)];
  const night = evaluateNightShift({
    pairs,
    nightExtensionEnabled: day.nightExtensionEnabled,
    tolerancePerPunchMinutes: 0,
  });
  const eligible = Math.min(night.nightClockMinutes + night.nightExtensionMinutes, expected);
  return expected + Math.round(eligible / 7);
}

export function generateAej(
  a: Employer & { developerName: string; email: string },
  employees: Employment[],
) {
  validateEmployer(a);
  check(employees.length, 'Nenhum vínculo para a competência.');
  check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email), 'E-mail do desenvolvedor inválido.');
  const records: string[][] = Array.from({ length: 9 }, () => []);
  const add = (n: number, ...fields: (string | number)[]) =>
    records[n]!.push(['0' + n, ...fields].join('|'));
  add(
    1,
    1,
    a.companyCnpj,
    '',
    a.cno ?? '',
    field(a.companyLegalName, 150),
    a.start,
    a.end,
    a.generated,
    '002',
  );
  add(2, 1, 3, a.inpi);
  const cpfs = new Set<string>();
  const multiple = new Set<string>();
  const registrations = new Set<string>();
  const schedules = new Map<string, string>();
  for (const emp of employees) {
    if (cpfs.has(emp.cpf)) multiple.add(emp.cpf);
    cpfs.add(emp.cpf);
  }
  employees.forEach((emp, index) => {
    const id = index + 1;
    check(isValidCpf(emp.cpf), 'CPF de vínculo inválido.');
    add(3, id, emp.cpf, field(emp.name, 150));
    if (multiple.has(emp.cpf)) {
      check(emp.registration, 'Vínculos com CPF repetido exigem matrícula eSocial.');
      const key = emp.cpf + ':' + field(emp.registration, 30);
      check(!registrations.has(key), 'Matrícula eSocial duplicada.');
      registrations.add(key);
      add(6, id, field(emp.registration, 30));
    }
    check(
      hasReferenceHours(emp.schedule),
      `Escala sem horário de referência para o AEJ (vínculo ${field(emp.name, 150)}). Informe entrada e saída na escala.`,
    );
    const duration = contractualDuration(emp.schedule);
    check(
      Number.isInteger(duration) && duration > 0 && duration <= 1440,
      'Duração contratual inválida.',
    );
    const clock = hours(emp.schedule);
    const signature = [duration, ...clock].join('|');
    let code = schedules.get(signature);
    if (!code) {
      code = 'H' + (schedules.size + 1);
      schedules.set(signature, code);
      add(4, code, duration, ...clock);
    }
    for (const mark of emp.marks) {
      check(
        dhPattern.test(mark.stamp) &&
          Number.isInteger(mark.pair) &&
          mark.pair <= 999 &&
          (mark.type === 'D' ? mark.pair === 0 : mark.pair >= 1),
        'Marcação AEJ inválida.',
      );
      const reason = mark.type === 'D' || mark.source === 'I' ? field(mark.reason, 150) : '';
      add(
        5,
        id,
        mark.stamp,
        mark.source === 'O' ? 1 : '',
        mark.type,
        mark.pair,
        mark.source,
        mark.type === 'E' && mark.pair === 1 ? code : '',
        reason,
      );
    }
    for (const event of emp.events) {
      check(
        validDate(event.date) && event.date >= a.start && event.date <= a.end,
        'Evento fora da competência.',
      );
      if (event.type === '3') {
        const n = event.minutes;
        check(
          n && Number.isSafeInteger(n) && Math.abs(n) < 1e12,
          'Movimento de banco de horas inválido.',
        );
        add(7, id, 3, event.date, Math.abs(n), n > 0 ? 1 : 2);
      } else add(7, id, event.type, event.date, '', '');
    }
  });
  add(
    8,
    'Neuro Ponto PTRP',
    '0.1.0',
    idType(a.developer),
    a.developer,
    field(a.developerName, 150),
    field(a.email, 50),
  );
  const trailer = ['99', ...records.slice(1).map((rows) => rows.length)].join('|');
  return file(
    [...records.flat(), trailer],
    records[5]!.length,
    `AEJ_${a.companyCnpj}_${a.start.slice(0, 7)}.txt`,
  );
}
