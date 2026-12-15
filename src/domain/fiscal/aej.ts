import 'server-only';
import { createHash } from 'node:crypto';
import { formatIsoWithOffsetInTimeZone, type FiscalExportResult } from './afd';

export interface AejScheduleItem {
  code: string;
  entryTime: string | null;
  exitTime: string | null;
  dailyExpectedMinutes: number;
  breakMinutes: number;
}

export interface AejEmployeeItem {
  id: string;
  cpf: string;
  fullName: string;
  scheduleCode: string;
  bankBalanceMinutes: number;
}

export interface AejMarkingItem {
  employeeId: string;
  timestampUtc: string;
  /** O = Original (REP-P), I = Incluida (ajuste aprovado), D = Desconsiderada (ajuste aprovado) */
  origin: 'O' | 'I' | 'D';
  reason: string | null;
}

export interface AejAbsenceItem {
  employeeId: string;
  date: string; // YYYY-MM-DD
  type: 'ABSENT' | 'EXCUSED' | 'VACATION';
  minutes: number;
}

export interface GenerateAejInput {
  companyCnpj: string;
  companyLegalName: string;
  repPIdentifier: string;
  periodStart: string;
  periodEnd: string;
  generatedAtUtc: string;
  timeZone: string;
  schedules: AejScheduleItem[];
  employees: AejEmployeeItem[];
  markings: AejMarkingItem[];
  absences: AejAbsenceItem[];
}

function cleanPipe(value: string): string {
  return value.replace(/[|\r\n]/g, ' ').trim();
}

/**
 * Gera o Arquivo Eletronico de Jornada (AEJ) delimitado por pipe '|' conforme Portaria MTE 671/2021.
 */
export function generateAej(input: GenerateAejInput): FiscalExportResult {
  const {
    companyCnpj,
    companyLegalName,
    repPIdentifier,
    periodStart,
    periodEnd,
    generatedAtUtc,
    timeZone,
    schedules,
    employees,
    markings,
    absences,
  } = input;

  const lines: string[] = [];
  const counts = { r02: 0, r03: 0, r04: 0, r05: 0, r07: 0, r08: 0 };

  // 01 — Cabecalho
  lines.push(
    [
      '01',
      '1', // CNPJ
      companyCnpj.replace(/\D/g, ''),
      '',  // CAEPF/CNO
      cleanPipe(companyLegalName),
      periodStart,
      periodEnd,
      formatIsoWithOffsetInTimeZone(generatedAtUtc, timeZone),
      '001', // Versao AEJ Portaria 671
    ].join('|'),
  );

  // 02 — Identificacao do REP-P utilizado (tipo 3 = REP-P)
  lines.push(['02', '1', '3', repPIdentifier.replace(/\D/g, '')].join('|'));
  counts.r02 += 1;

  // 03 — Vinculos (Colaboradores)
  const empIndexById = new Map<string, number>();
  employees.forEach((emp, idx) => {
    const seq = idx + 1;
    empIndexById.set(emp.id, seq);
    lines.push(
      ['03', String(seq), emp.cpf.replace(/\D/g, ''), cleanPipe(emp.fullName)].join('|'),
    );
    counts.r03 += 1;
  });

  // 04 — Horarios Contratuais
  for (const sch of schedules) {
    lines.push(
      [
        '04',
        cleanPipe(sch.code),
        String(sch.dailyExpectedMinutes),
        sch.entryTime ?? '',
        sch.exitTime ?? '',
        String(sch.breakMinutes),
      ].join('|'),
    );
    counts.r04 += 1;
  }

  // 05 — Marcacoes (O = Original, I = Incluida, D = Desconsiderada)
  const sortedMarkings = [...markings].sort(
    (a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime(),
  );
  for (const m of sortedMarkings) {
    const empSeq = empIndexById.get(m.employeeId);
    if (!empSeq) continue;
    lines.push(
      [
        '05',
        String(empSeq),
        formatIsoWithOffsetInTimeZone(m.timestampUtc, timeZone),
        '1', // idRep
        m.origin,
        m.reason ? cleanPipe(m.reason) : '',
      ].join('|'),
    );
    counts.r05 += 1;
  }

  // 07 — Ausencias, Ferias e Saldo de Banco de Horas
  for (const abs of absences) {
    const empSeq = empIndexById.get(abs.employeeId);
    if (!empSeq) continue;
    lines.push(
      ['07', String(empSeq), abs.type, abs.date, String(abs.minutes)].join('|'),
    );
    counts.r07 += 1;
  }
  for (const emp of employees) {
    const empSeq = empIndexById.get(emp.id);
    if (!empSeq) continue;
    lines.push(
      ['07', String(empSeq), 'TIME_BANK_BALANCE', periodEnd, String(emp.bankBalanceMinutes)].join('|'),
    );
    counts.r07 += 1;
  }

  // 08 — Identificacao do Programa de Tratamento de Registro de Ponto (PTRP)
  lines.push(['08', 'Neuro Ponto PTRP', '0.1.0', '1', companyCnpj.replace(/\D/g, '')].join('|'));
  counts.r08 += 1;

  // 99 — Trailer com totalizadores
  lines.push(
    [
      '99',
      String(counts.r02),
      String(counts.r03),
      String(counts.r04),
      String(counts.r05),
      String(counts.r07),
      String(counts.r08),
    ].join('|'),
  );

  const content = `${lines.join('\r\n')}\r\n`;
  const fileSha256 = createHash('sha256').update(content, 'utf8').digest('hex');

  return {
    content,
    recordCount: counts.r05,
    fileSha256,
  };
}
