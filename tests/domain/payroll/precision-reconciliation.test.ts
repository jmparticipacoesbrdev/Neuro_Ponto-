import { describe, expect, it } from 'vitest';
import {
  PAYROLL_COLUMNS,
  buildPayrollLines,
  computeManagementKpis,
  formatCentesimalHours,
  serializePayrollCsv,
  toCentiHours,
  type PayrollLine,
  type PayrollSheetSource,
} from '@/domain/payroll/payroll-export';
import { buildPayrollXlsxParts } from '@/domain/payroll/payroll-xlsx';

// A09-02: arredondamento único por linha (centésimos de hora, meia unidade para longe do
// zero). CSV e aba Folha levam o MESMO valor; o Resumo é a soma desses valores.
const ZERO_TOTALS = Object.fromEntries([
  'expectedMinutes', 'nightClockMinutes', 'nightExtensionMinutes', 'nightReductionMinutes',
  'overtime50Minutes', 'overtime100Minutes', 'deficitMinutes', 'payrollOvertime50Minutes',
  'payrollOvertime100Minutes', 'payrollDeficitMinutes', 'closingBankBalanceMinutes', 'expiredPayoutMinutes',
].map((k) => [k, 0]));

function sheet(i: number, totals: Record<string, number>, bankEntries: unknown[] = []): PayrollSheetSource {
  return {
    timesheetId: `ts-${i}`,
    employeeId: `emp-${i}`,
    employeeName: `Colaborador ${String(i).padStart(4, '0')}`,
    employeeCpf: '11144477735',
    esocialRegistration: null,
    branchName: 'Matriz',
    referenceMonth: '2026-11',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    status: 'CLOSED',
    totals: { ...ZERO_TOTALS, ...totals },
    snapshot: { bankEntries, days: [], vacations: [] },
  };
}

const META = {
  companyLegalName: 'Neuro Ponto LTDA',
  companyCnpj: '11222333000181',
  referenceMonth: '2026-11',
  branchName: null,
  generatedAtIso: '2026-12-16T12:00:00.000Z',
};

function xlsx(lines: PayrollLine[]) {
  return buildPayrollXlsxParts(lines, computeManagementKpis(lines, { openTimesheetsCount: 0 }), META);
}

/** Linhas da planilha como listas de valores (texto inline ou número). */
function sheetRows(xml: string): string[][] {
  return [...xml.matchAll(/<row[^>]*>(.*?)<\/row>/g)].map(([, row]) =>
    [...row!.matchAll(/<c [^>]*?>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/g)].map(([, t, v]) => t ?? v ?? ''),
  );
}

function summaryByCode(lines: PayrollLine[]): Map<string, { hours: string; minutes: string }> {
  const rows = sheetRows(xlsx(lines)['xl/worksheets/sheet2.xml']!);
  const header = rows.findIndex((r) => r[0] === 'Verba');
  expect(rows[header]).toEqual(['Verba', 'Descrição', 'Total (h)', 'Total (min)']);
  return new Map(rows.slice(header + 1).map((r) => [r[0]!, { hours: r[2]!, minutes: r[3]! }]));
}

function csvCentiSums(lines: PayrollLine[]): Map<string, number> {
  const [head, ...rows] = serializePayrollCsv(lines, { companyCnpj: META.companyCnpj, referenceMonth: '2026-11' })
    .slice(1).trimEnd().split('\r\n').map((r) => r.split(';'));
  const sums = new Map<string, number>();
  for (const column of PAYROLL_COLUMNS) {
    if (column.unit === 'days') continue;
    const idx = head!.indexOf(column.code);
    sums.set(column.code, rows.reduce((acc, r) => acc + Math.round(Number(r[idx]!.replace(',', '.')) * 100), 0));
  }
  return sums;
}

describe('toCentiHours — fonte única do arredondamento', () => {
  it.each([
    [0, 0], [1, 2], [3, 5], [20, 33], [46, 77], [90, 150],
    [10_514, 17_523], [10_560, 17_600], [-1, -2], [-30, -50], [-46, -77],
  ])('%i min → %i centésimos', (minutes, centi) => {
    expect(toCentiHours(minutes)).toBe(centi);
  });

  it('meia unidade arredonda para longe do zero, de forma simétrica', () => {
    // 0,3 min = 0,5 centésimo; minutos são inteiros, então o caso aparece em múltiplos de 3 + 0,3
    expect(toCentiHours(0.3)).toBe(1);
    expect(toCentiHours(-0.3)).toBe(-1);
  });

  it('o texto do CSV vem do mesmo valor', () => {
    expect(formatCentesimalHours(1)).toBe('0,02');
    expect(formatCentesimalHours(-1)).toBe('-0,02');
    expect(formatCentesimalHours(10_514)).toBe('175,23');
  });
});

describe('A09-02 — CSV e XLSX conciliam', () => {
  it('caso da auditoria: 3 × 1 min de HE50 → 0,02 por linha e 0,06 no CSV e no Resumo', () => {
    const lines = buildPayrollLines([1, 2, 3].map((i) => sheet(i, { payrollOvertime50Minutes: 1 })), []);
    expect(csvCentiSums(lines).get('HE50')).toBe(6);

    const folha = sheetRows(xlsx(lines)['xl/worksheets/sheet1.xml']!);
    const he50 = folha[0]!.indexOf('HE50');
    expect(folha.slice(1).map((r) => r[he50])).toEqual(['0.02', '0.02', '0.02']);

    expect(summaryByCode(lines).get('HE50')).toEqual({ hours: '0.06', minutes: '3' });
  });

  it('valores negativos (saldo do banco) somam com sinal nos dois formatos', () => {
    const lines = buildPayrollLines([
      sheet(1, { closingBankBalanceMinutes: -1 }),
      sheet(2, { closingBankBalanceMinutes: -46 }),
      sheet(3, { closingBankBalanceMinutes: 20 }),
    ], []);
    expect(csvCentiSums(lines).get('BH_SALDO')).toBe(-2 - 77 + 33);
    expect(summaryByCode(lines).get('BH_SALDO')).toEqual({ hours: '-0.46', minutes: '-27' });
  });

  it('propriedade: em conjuntos aleatórios, a soma de cada coluna do CSV é igual ao total do Resumo', () => {
    let state = 0x5eed;
    const rand = (max: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
      return state % max;
    };
    for (let round = 0; round < 1000; round += 1) {
      const count = 1 + rand(12);
      const sources = Array.from({ length: count }, (_, i) => {
        const expired = rand(30);
        return sheet(i, {
          payrollOvertime50Minutes: expired + rand(600),
          expiredPayoutMinutes: expired,
          payrollOvertime100Minutes: rand(300),
          nightClockMinutes: rand(400),
          nightExtensionMinutes: rand(60),
          nightReductionMinutes: rand(60),
          payrollDeficitMinutes: rand(500),
          closingBankBalanceMinutes: rand(2000) - 1000,
          standbyEquivalentPayMinutes: rand(200),
          activatedWorkedMinutes: rand(100),
          excusedMinutes: rand(480),
        }, [{ entry_type: 'CREDIT', minutes: rand(300) }, { entry_type: 'DEBIT', minutes: -rand(300) }]);
      });
      const lines = buildPayrollLines(sources, []);
      const csv = csvCentiSums(lines);
      const summary = summaryByCode(lines);
      for (const [code, centi] of csv) {
        expect(Math.round(Number(summary.get(code)!.hours) * 100), `rodada ${round} ${code}`).toBe(centi);
        const minutes = lines.reduce((acc, l) => acc + l.verbas[code as keyof PayrollLine['verbas']], 0);
        expect(Number(summary.get(code)!.minutes)).toBe(minutes);
        // tolerância documentada: no máximo 0,5 centésimo por linha entre total exato e soma das linhas
        expect(Math.abs(centi - (minutes * 100) / 60)).toBeLessThanOrEqual(0.5 * lines.length + 1e-9);
      }
    }
  });
});
