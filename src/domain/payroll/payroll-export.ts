import 'server-only';

/**
 * Consolidação dos espelhos mensais FECHADOS em verbas de folha.
 *
 * Fonte única: totals_json/snapshot_json congelados no fechamento (nada é recalculado
 * aqui), garantindo que a folha reflita exatamente o espelho assinado pelo colaborador.
 * Valores em minutos; a exportação converte para horas centesimais.
 */

export type PayrollVerbaCode =
  | 'HE50'
  | 'HE100'
  | 'ADN'
  | 'RHN'
  | 'FALTA'
  | 'BH_CRED'
  | 'BH_DEB'
  | 'BH_SALDO'
  | 'BH_EXP'
  | 'SOBREAV'
  | 'ACION'
  | 'ABONO_MIN'
  | 'FERIAS_DIAS'
  | 'ABONO_PEC_DIAS'
  | 'INTRA_INDEN';

export interface PayrollColumn {
  code: PayrollVerbaCode;
  label: string;
  unit: 'minutes' | 'days';
}

/** Ordem estável das colunas de verbas (contrato do CSV/XLSX). */
export const PAYROLL_COLUMNS: readonly PayrollColumn[] = [
  { code: 'HE50', label: 'Hora extra 50% (folha)', unit: 'minutes' },
  { code: 'HE100', label: 'Hora extra 100% (folha)', unit: 'minutes' },
  { code: 'ADN', label: 'Adicional noturno (horas noturnas + prorrogação)', unit: 'minutes' },
  { code: 'RHN', label: 'Redução da hora noturna', unit: 'minutes' },
  { code: 'FALTA', label: 'Faltas/atrasos a descontar (folha)', unit: 'minutes' },
  { code: 'BH_CRED', label: 'Banco de horas — créditos do mês', unit: 'minutes' },
  { code: 'BH_DEB', label: 'Banco de horas — débitos do mês', unit: 'minutes' },
  { code: 'BH_SALDO', label: 'Banco de horas — saldo final', unit: 'minutes' },
  { code: 'BH_EXP', label: 'Banco de horas — vencido pago em folha (HE 50%)', unit: 'minutes' },
  { code: 'SOBREAV', label: 'Sobreaviso (1/3 da hora)', unit: 'minutes' },
  { code: 'ACION', label: 'Sobreaviso — horas acionadas', unit: 'minutes' },
  { code: 'ABONO_MIN', label: 'Ausências abonadas', unit: 'minutes' },
  { code: 'FERIAS_DIAS', label: 'Dias de férias na competência', unit: 'days' },
  { code: 'ABONO_PEC_DIAS', label: 'Abono pecuniário de férias (dias)', unit: 'days' },
  // Acrescentada ao final para não deslocar as colunas já consumidas pela folha.
  { code: 'INTRA_INDEN', label: 'Intervalo intrajornada suprimido — indenização 50% (Art. 71 §4º)', unit: 'minutes' },
];

export type PayrollTimesheetStatus = 'CLOSED' | 'SIGNED';

export interface PayrollSheetSource {
  timesheetId: string;
  employeeId: string;
  employeeName: string;
  employeeCpf: string;
  esocialRegistration: string | null;
  branchName: string;
  referenceMonth: string;
  periodStart: string;
  periodEnd: string;
  status: PayrollTimesheetStatus;
  totals: unknown;
  snapshot: unknown;
}

export interface PayrollVacationSource {
  employeeId: string;
  startDate: string;
  abonoPecuniarioDays: number;
}

export interface PayrollLineMetrics {
  expectedMinutes: number;
  deficitMinutes: number;
  overtime50Minutes: number;
  overtime100Minutes: number;
  intrajornadaDeficitMinutes: number;
  interjornadaDeficitMinutes: number;
  incompleteDaysCount: number;
}

export interface PayrollLine {
  timesheetId: string;
  employeeId: string;
  employeeName: string;
  employeeCpf: string;
  esocialRegistration: string | null;
  branchName: string;
  referenceMonth: string;
  status: PayrollTimesheetStatus;
  verbas: Record<PayrollVerbaCode, number>;
  metrics: PayrollLineMetrics;
}

export class PayrollDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayrollDataError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readInt(
  source: Record<string, unknown>,
  key: string,
  timesheetId: string,
  required: boolean,
): number {
  const value = source[key];
  if (value === undefined || value === null) {
    if (required) {
      throw new PayrollDataError(`Espelho ${timesheetId}: total obrigatório ausente (${key}).`);
    }
    return 0;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new PayrollDataError(`Espelho ${timesheetId}: total inválido (${key}).`);
  }
  return value;
}

function buildLine(sheet: PayrollSheetSource, vacations: readonly PayrollVacationSource[]): PayrollLine {
  const id = sheet.timesheetId;
  if (!isRecord(sheet.totals)) {
    throw new PayrollDataError(`Espelho ${id}: totals_json inválido.`);
  }
  const t = sheet.totals;
  const req = (key: string) => readInt(t, key, id, true);
  const opt = (key: string) => readInt(t, key, id, false);

  const payrollOvertime50 = req('payrollOvertime50Minutes');
  const expiredPayout = req('expiredPayoutMinutes');
  // Com banco de horas, payrollOvertime50Minutes JÁ contém o vencido (expiredPayout).
  // HE50 de folha = HE 50% direta; o vencido sai em BH_EXP para não pagar em dobro.
  const directOvertime50 = payrollOvertime50 - expiredPayout;
  if (directOvertime50 < 0 || expiredPayout < 0) {
    throw new PayrollDataError(`Espelho ${id}: HE 50% de folha inconsistente com o vencido do banco.`);
  }

  const snapshot = isRecord(sheet.snapshot) ? sheet.snapshot : {};
  const bankEntries = Array.isArray(snapshot.bankEntries) ? snapshot.bankEntries : [];
  let bankCredits = 0;
  let bankDebits = 0;
  for (const entry of bankEntries) {
    if (!isRecord(entry) || typeof entry.entry_type !== 'string') {
      throw new PayrollDataError(`Espelho ${id}: movimento de banco de horas inválido.`);
    }
    const minutes = readInt(entry, 'minutes', id, true);
    if (entry.entry_type === 'CREDIT') bankCredits += minutes;
    else if (entry.entry_type === 'DEBIT') bankDebits += -minutes;
  }

  const days = Array.isArray(snapshot.days) ? snapshot.days : [];
  const vacationDays = days.filter((d) => isRecord(d) && d.status === 'VACATION').length;

  // A09-01: o abono pecuniário e sua origem são congelados no espelho fechado. Só espelhos
  // anteriores ao campo `vacations` caem na base viva (estável após a trava de período fechado).
  let abonoPecuniarioDays: number;
  if ('vacations' in snapshot) {
    if (!Array.isArray(snapshot.vacations)) {
      throw new PayrollDataError(`Espelho ${id}: férias congeladas inválidas.`);
    }
    abonoPecuniarioDays = 0;
    for (const vacation of snapshot.vacations) {
      if (!isRecord(vacation)) throw new PayrollDataError(`Espelho ${id}: férias congeladas inválidas.`);
      const days = readInt(vacation, 'abonoPecuniarioDays', id, true);
      if (days < 0) throw new PayrollDataError(`Espelho ${id}: férias congeladas inválidas.`);
      abonoPecuniarioDays += days;
    }
  } else {
    abonoPecuniarioDays = vacations
      .filter(
        (v) =>
          v.employeeId === sheet.employeeId &&
          v.startDate >= sheet.periodStart &&
          v.startDate <= sheet.periodEnd,
      )
      .reduce((acc, v) => acc + v.abonoPecuniarioDays, 0);
  }

  return {
    timesheetId: id,
    employeeId: sheet.employeeId,
    employeeName: sheet.employeeName,
    employeeCpf: sheet.employeeCpf,
    esocialRegistration: sheet.esocialRegistration,
    branchName: sheet.branchName,
    referenceMonth: sheet.referenceMonth,
    status: sheet.status,
    verbas: {
      HE50: directOvertime50,
      HE100: req('payrollOvertime100Minutes'),
      ADN: req('nightClockMinutes') + req('nightExtensionMinutes'),
      RHN: req('nightReductionMinutes'),
      FALTA: req('payrollDeficitMinutes'),
      BH_CRED: bankCredits,
      BH_DEB: bankDebits,
      BH_SALDO: req('closingBankBalanceMinutes'),
      BH_EXP: expiredPayout,
      SOBREAV: opt('standbyEquivalentPayMinutes'),
      ACION: opt('activatedWorkedMinutes'),
      ABONO_MIN: opt('excusedMinutes'),
      FERIAS_DIAS: vacationDays,
      ABONO_PEC_DIAS: abonoPecuniarioDays,
      // Minutos de intervalo suprimido (base do pagamento de 50%). Natureza indenizatória,
      // distinta da HE: o trabalho acima do limite diário continua em HE50/HE100.
      INTRA_INDEN: opt('intrajornadaDeficitMinutes'),
    },
    metrics: {
      expectedMinutes: req('expectedMinutes'),
      deficitMinutes: req('deficitMinutes'),
      overtime50Minutes: req('overtime50Minutes'),
      overtime100Minutes: req('overtime100Minutes'),
      intrajornadaDeficitMinutes: opt('intrajornadaDeficitMinutes'),
      interjornadaDeficitMinutes: opt('interjornadaDeficitMinutes'),
      incompleteDaysCount: opt('incompleteDaysCount'),
    },
  };
}

export function buildPayrollLines(
  sheets: readonly PayrollSheetSource[],
  vacations: readonly PayrollVacationSource[],
): PayrollLine[] {
  return sheets
    .map((s) => buildLine(s, vacations))
    .sort(
      (a, b) =>
        a.branchName.localeCompare(b.branchName, 'pt-BR') ||
        a.employeeName.localeCompare(b.employeeName, 'pt-BR') ||
        a.employeeId.localeCompare(b.employeeId),
    );
}

export interface ManagementKpis {
  closedTimesheetsCount: number;
  openTimesheetsCount: number;
  expectedMinutes: number;
  absenceMinutes: number;
  /** Déficit (faltas/atrasos não abonados) sobre jornada esperada, em %, 2 casas. */
  absenteeismPercent: number | null;
  overtime50Minutes: number;
  overtime100Minutes: number;
  overtimeTotalMinutes: number;
  intrajornadaAlerts: number;
  interjornadaAlerts: number;
  incompleteDays: number;
  nightMinutes: number;
  standbyPayMinutes: number;
}

export function computeManagementKpis(
  lines: readonly PayrollLine[],
  context: { openTimesheetsCount: number },
): ManagementKpis {
  let expected = 0;
  let absence = 0;
  let he50 = 0;
  let he100 = 0;
  let intra = 0;
  let inter = 0;
  let incomplete = 0;
  let night = 0;
  let standby = 0;
  for (const line of lines) {
    expected += line.metrics.expectedMinutes;
    absence += line.metrics.deficitMinutes;
    he50 += line.metrics.overtime50Minutes;
    he100 += line.metrics.overtime100Minutes;
    if (line.metrics.intrajornadaDeficitMinutes > 0) intra += 1;
    if (line.metrics.interjornadaDeficitMinutes > 0) inter += 1;
    incomplete += line.metrics.incompleteDaysCount;
    night += line.verbas.ADN;
    standby += line.verbas.SOBREAV;
  }
  return {
    closedTimesheetsCount: lines.length,
    openTimesheetsCount: context.openTimesheetsCount,
    expectedMinutes: expected,
    absenceMinutes: absence,
    absenteeismPercent: expected > 0 ? Math.round((absence * 10_000) / expected) / 100 : null,
    overtime50Minutes: he50,
    overtime100Minutes: he100,
    overtimeTotalMinutes: he50 + he100,
    intrajornadaAlerts: intra,
    interjornadaAlerts: inter,
    incompleteDays: incomplete,
    nightMinutes: night,
    standbyPayMinutes: standby,
  };
}

/** Minutos → horas centesimais com vírgula (90 → "1,50"), arredondamento ao centésimo. */
/**
 * A09-02: fonte única do arredondamento de folha. Minutos → centésimos de hora, com a meia
 * unidade arredondada para longe do zero (simétrico para negativos). Cada rubrica de cada
 * colaborador é arredondada UMA vez; CSV e XLSX levam este mesmo valor e os totais são a
 * soma das linhas.
 */
export function toCentiHours(minutes: number): number {
  const centi = Math.round((Math.abs(minutes) * 100) / 60);
  return minutes < 0 && centi > 0 ? -centi : centi;
}

export function formatCentesimalHours(minutes: number): string {
  const centi = toCentiHours(minutes);
  const abs = Math.abs(centi);
  return `${centi < 0 ? '-' : ''}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}

export function formatCpfMask(cpf: string): string {
  const d = cpf.replace(/\D/g, '');
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : d;
}

export function formatCnpjMask(cnpj: string): string {
  const d = cnpj.replace(/\D/g, '');
  return d.length === 14
    ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`
    : d;
}

export const PAYROLL_STATUS_LABEL: Record<PayrollTimesheetStatus, string> = {
  CLOSED: 'Fechado',
  SIGNED: 'Assinado',
};

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** Campo texto do CSV: neutraliza fórmula (CWE-1236) e aplica aspas quando necessário. */
function csvText(value: string): string {
  const guarded = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return /[;"\r\n]/.test(guarded) || guarded !== value
    ? `"${guarded.replace(/"/g, '""')}"`
    : guarded;
}

export const PAYROLL_CSV_FIXED_HEADER = [
  'Competencia',
  'CNPJ',
  'Filial',
  'Matricula',
  'Colaborador',
  'CPF',
  'Status',
] as const;

/** CSV padrão Excel BR: UTF-8 com BOM, separador ";", vírgula decimal, CRLF. */
export function serializePayrollCsv(
  lines: readonly PayrollLine[],
  meta: { companyCnpj: string; referenceMonth: string },
): string {
  const rows: string[] = [
    [...PAYROLL_CSV_FIXED_HEADER, ...PAYROLL_COLUMNS.map((c) => c.code)].join(';'),
  ];
  const cnpj = formatCnpjMask(meta.companyCnpj);
  for (const line of lines) {
    const fixed = [
      csvText(meta.referenceMonth),
      csvText(cnpj),
      csvText(line.branchName),
      csvText(line.esocialRegistration ?? ''),
      csvText(line.employeeName),
      csvText(formatCpfMask(line.employeeCpf)),
      csvText(PAYROLL_STATUS_LABEL[line.status]),
    ];
    const values = PAYROLL_COLUMNS.map((c) =>
      c.unit === 'days' ? String(line.verbas[c.code]) : formatCentesimalHours(line.verbas[c.code]),
    );
    rows.push([...fixed, ...values].join(';'));
  }
  return `﻿${rows.join('\r\n')}\r\n`;
}
