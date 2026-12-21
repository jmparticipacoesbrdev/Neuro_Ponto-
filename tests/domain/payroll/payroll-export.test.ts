import { describe, expect, it } from 'vitest';
import {
  PAYROLL_COLUMNS,
  PayrollDataError,
  buildPayrollLines,
  computeManagementKpis,
  formatCentesimalHours,
  serializePayrollCsv,
  type PayrollSheetSource,
  type PayrollVacationSource,
} from '@/domain/payroll/payroll-export';

function totals(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workedClockMinutes: 9600,
    expectedMinutes: 9600,
    nightClockMinutes: 0,
    nightExtensionMinutes: 0,
    nightReductionMinutes: 0,
    totalComputedMinutes: 9600,
    overtime50Minutes: 0,
    overtime100Minutes: 0,
    deficitMinutes: 0,
    excusedMinutes: 0,
    intrajornadaDeficitMinutes: 0,
    incompleteDaysCount: 0,
    adjustedDaysCount: 0,
    standbyMinutes: 0,
    standbyEquivalentPayMinutes: 0,
    activatedWorkedMinutes: 0,
    interjornadaDeficitMinutes: 0,
    timeBankPolicy: 'NONE',
    openingBankBalanceMinutes: 0,
    closingBankBalanceMinutes: 0,
    payrollOvertime50Minutes: 0,
    payrollOvertime100Minutes: 0,
    payrollDeficitMinutes: 0,
    expiredPayoutMinutes: 0,
    ...overrides,
  };
}

function sheet(overrides: Partial<PayrollSheetSource> = {}): PayrollSheetSource {
  return {
    timesheetId: 'ts-1',
    employeeId: 'emp-1',
    employeeName: 'João Silva',
    employeeCpf: '11144477735',
    esocialRegistration: 'MAT-001',
    branchName: 'Matriz',
    referenceMonth: '2026-11',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    status: 'CLOSED',
    totals: totals(),
    snapshot: { bankEntries: [], days: [] },
    ...overrides,
  };
}

describe('buildPayrollLines — consolidação de verbas de folha', () => {
  it('mapeia os totais congelados do espelho para as verbas de folha', () => {
    const [line] = buildPayrollLines(
      [
        sheet({
          totals: totals({
            payrollOvertime50Minutes: 90,
            payrollOvertime100Minutes: 480,
            nightClockMinutes: 420,
            nightExtensionMinutes: 60,
            nightReductionMinutes: 69,
            payrollDeficitMinutes: 45,
            standbyEquivalentPayMinutes: 160,
            activatedWorkedMinutes: 120,
            excusedMinutes: 240,
            intrajornadaDeficitMinutes: 30,
          }),
        }),
      ],
      [],
    );

    expect(line).toMatchObject({
      employeeName: 'João Silva',
      employeeCpf: '11144477735',
      esocialRegistration: 'MAT-001',
      branchName: 'Matriz',
      status: 'CLOSED',
      verbas: {
        HE50: 90,
        HE100: 480,
        ADN: 480,
        RHN: 69,
        FALTA: 45,
        BH_CRED: 0,
        BH_DEB: 0,
        BH_SALDO: 0,
        BH_EXP: 0,
        SOBREAV: 160,
        ACION: 120,
        ABONO_MIN: 240,
        FERIAS_DIAS: 0,
        ABONO_PEC_DIAS: 0,
        INTRA_INDEN: 30,
      },
    });
  });

  it('INTRA_INDEN é 0 quando o espelho não tem déficit de intrajornada e não altera HE50', () => {
    const [line] = buildPayrollLines(
      [sheet({ totals: totals({ payrollOvertime50Minutes: 30 }) })],
      [],
    );
    expect(line!.verbas.INTRA_INDEN).toBe(0);
    expect(line!.verbas.HE50).toBe(30);
  });

  it('não paga em dobro o vencimento do banco: HE50 de folha exclui o expiredPayout já embutido', () => {
    const [line] = buildPayrollLines(
      [
        sheet({
          totals: totals({
            timeBankPolicy: 'BANK_6M',
            overtime50Minutes: 120,
            deficitMinutes: 30,
            payrollOvertime50Minutes: 200,
            expiredPayoutMinutes: 200,
            openingBankBalanceMinutes: 500,
            closingBankBalanceMinutes: 390,
          }),
          snapshot: {
            bankEntries: [
              { entry_type: 'DEBIT', minutes: -30 },
              { entry_type: 'EXPIRATION_PAYOUT', minutes: -200 },
              { entry_type: 'CREDIT', minutes: 120 },
            ],
            days: [],
          },
        }),
      ],
      [],
    );

    expect(line!.verbas).toMatchObject({
      HE50: 0,
      BH_EXP: 200,
      BH_CRED: 120,
      BH_DEB: 30,
      BH_SALDO: 390,
    });
  });

  it('conta dias de férias do snapshot e o abono pecuniário de férias iniciadas na competência', () => {
    const vacations: PayrollVacationSource[] = [
      { employeeId: 'emp-1', startDate: '2026-11-10', abonoPecuniarioDays: 10 },
      { employeeId: 'emp-1', startDate: '2026-10-01', abonoPecuniarioDays: 5 },
      { employeeId: 'emp-2', startDate: '2026-11-10', abonoPecuniarioDays: 7 },
    ];
    const [line] = buildPayrollLines(
      [
        sheet({
          snapshot: {
            bankEntries: [],
            days: [
              { shiftDate: '2026-11-10', status: 'VACATION' },
              { shiftDate: '2026-11-11', status: 'VACATION' },
              { shiftDate: '2026-11-12', status: 'OK' },
            ],
          },
        }),
      ],
      vacations,
    );

    expect(line!.verbas.FERIAS_DIAS).toBe(2);
    expect(line!.verbas.ABONO_PEC_DIAS).toBe(10);
  });

  describe('A09-01 — abono pecuniário congelado no espelho', () => {
    const frozen = (abono: number) => sheet({
      snapshot: {
        bankEntries: [],
        days: [],
        vacations: [{ id: 'vac-1', startDate: '2026-11-10', endDate: '2026-11-29', abonoPecuniarioDays: abono }],
      },
    });

    it('usa o abono gravado no fechamento e ignora pedidos aprovados depois', () => {
      const late: PayrollVacationSource[] = [
        { employeeId: 'emp-1', startDate: '2026-11-10', abonoPecuniarioDays: 10 },
        { employeeId: 'emp-1', startDate: '2026-11-20', abonoPecuniarioDays: 10 },
      ];
      const [line] = buildPayrollLines([frozen(5)], late);
      expect(line!.verbas.ABONO_PEC_DIAS).toBe(5);
    });

    it('espelho fechado sem férias congeladas exporta zero mesmo com aprovação posterior', () => {
      const [line] = buildPayrollLines(
        [sheet({ snapshot: { bankEntries: [], days: [], vacations: [] } })],
        [{ employeeId: 'emp-1', startDate: '2026-11-10', abonoPecuniarioDays: 10 }],
      );
      expect(line!.verbas.ABONO_PEC_DIAS).toBe(0);
    });

    it('duas reemissões do mesmo espelho dão o mesmo resultado, qualquer que seja a base viva', () => {
      const first = buildPayrollLines([frozen(5)], []);
      const second = buildPayrollLines([frozen(5)], [{ employeeId: 'emp-1', startDate: '2026-11-01', abonoPecuniarioDays: 30 }]);
      expect(second).toEqual(first);
    });

    it('espelho antigo (sem o campo vacations) mantém a leitura da base', () => {
      const [line] = buildPayrollLines(
        [sheet()],
        [{ employeeId: 'emp-1', startDate: '2026-11-10', abonoPecuniarioDays: 10 }],
      );
      expect(line!.verbas.ABONO_PEC_DIAS).toBe(10);
    });

    it('férias congeladas inválidas falham de forma explícita', () => {
      const bad = sheet({ snapshot: { bankEntries: [], days: [], vacations: [{ id: 'vac-1', abonoPecuniarioDays: 1.5 }] } });
      expect(() => buildPayrollLines([bad], [])).toThrow(PayrollDataError);
      const negative = sheet({ snapshot: { bankEntries: [], days: [], vacations: [{ id: 'vac-1', abonoPecuniarioDays: -1 }] } });
      expect(() => buildPayrollLines([negative], [])).toThrow(PayrollDataError);
      const notArray = sheet({ snapshot: { bankEntries: [], days: [], vacations: {} } });
      expect(() => buildPayrollLines([notArray], [])).toThrow(PayrollDataError);
    });
  });

  it('ordena por filial e nome (pt-BR) e tolera campos opcionais ausentes como zero', () => {
    const base = totals();
    delete base.standbyEquivalentPayMinutes;
    delete base.activatedWorkedMinutes;
    const lines = buildPayrollLines(
      [
        sheet({ employeeId: 'b', employeeName: 'Ângela', branchName: 'Matriz', totals: base }),
        sheet({ employeeId: 'c', employeeName: 'Bruno', branchName: 'Filial Sul' }),
        sheet({ employeeId: 'a', employeeName: 'Álvaro', branchName: 'Matriz' }),
      ],
      [],
    );
    expect(lines.map((l) => l.employeeName)).toEqual(['Bruno', 'Álvaro', 'Ângela']);
    expect(lines[2]!.verbas.SOBREAV).toBe(0);
  });

  it('falha de forma explícita quando um total obrigatório está ausente ou não é inteiro', () => {
    const missing = totals();
    delete missing.payrollOvertime50Minutes;
    expect(() => buildPayrollLines([sheet({ totals: missing })], [])).toThrow(PayrollDataError);
    expect(() =>
      buildPayrollLines([sheet({ totals: totals({ payrollDeficitMinutes: 1.5 }) })], []),
    ).toThrow(PayrollDataError);
    expect(() =>
      buildPayrollLines([sheet({ totals: totals({ nightClockMinutes: '10' }) })], []),
    ).toThrow(PayrollDataError);
  });
});

describe('computeManagementKpis — indicadores gerenciais', () => {
  it('calcula absenteísmo, HE total e alertas de intrajornada/interjornada', () => {
    const lines = buildPayrollLines(
      [
        sheet({
          employeeId: 'a',
          totals: totals({
            expectedMinutes: 9600,
            deficitMinutes: 480,
            overtime50Minutes: 60,
            overtime100Minutes: 120,
            intrajornadaDeficitMinutes: 15,
            incompleteDaysCount: 2,
          }),
        }),
        sheet({
          employeeId: 'b',
          totals: totals({
            expectedMinutes: 9600,
            deficitMinutes: 0,
            overtime50Minutes: 30,
            interjornadaDeficitMinutes: 40,
          }),
        }),
      ],
      [],
    );

    expect(computeManagementKpis(lines, { openTimesheetsCount: 3 })).toEqual({
      closedTimesheetsCount: 2,
      openTimesheetsCount: 3,
      expectedMinutes: 19200,
      absenceMinutes: 480,
      absenteeismPercent: 2.5,
      overtime50Minutes: 90,
      overtime100Minutes: 120,
      overtimeTotalMinutes: 210,
      intrajornadaAlerts: 1,
      interjornadaAlerts: 1,
      incompleteDays: 2,
      nightMinutes: 0,
      standbyPayMinutes: 0,
    });
  });

  it('retorna absenteísmo nulo quando não há jornada esperada', () => {
    const kpis = computeManagementKpis([], { openTimesheetsCount: 0 });
    expect(kpis.absenteeismPercent).toBeNull();
    expect(kpis.closedTimesheetsCount).toBe(0);
  });
});

describe('formatCentesimalHours', () => {
  it('converte minutos em horas centesimais com vírgula decimal', () => {
    expect(formatCentesimalHours(0)).toBe('0,00');
    expect(formatCentesimalHours(90)).toBe('1,50');
    expect(formatCentesimalHours(1)).toBe('0,02');
    expect(formatCentesimalHours(-45)).toBe('-0,75');
    expect(formatCentesimalHours(6000)).toBe('100,00');
  });
});

describe('serializePayrollCsv — CSV padrão Excel BR', () => {
  const lines = buildPayrollLines(
    [
      sheet({
        totals: totals({ payrollOvertime50Minutes: 90, closingBankBalanceMinutes: -45 }),
      }),
      sheet({
        employeeId: 'emp-x',
        employeeName: '=HYPERLINK("http://evil";"x")',
        esocialRegistration: null,
        branchName: 'Filial; "Centro"',
      }),
    ],
    [],
  );
  const csv = serializePayrollCsv(lines, { companyCnpj: '11222333000181', referenceMonth: '2026-11' });

  it('começa com BOM UTF-8 e usa CRLF', () => {
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csv.slice(1).split('\r\n')).toHaveLength(lines.length + 2);
  });

  it('tem cabeçalho com todas as verbas na ordem estável', () => {
    const header = csv.slice(1).split('\r\n')[0]!.split(';');
    expect(header.slice(0, 7)).toEqual([
      'Competencia',
      'CNPJ',
      'Filial',
      'Matricula',
      'Colaborador',
      'CPF',
      'Status',
    ]);
    expect(header.slice(7)).toEqual(PAYROLL_COLUMNS.map((c) => c.code));
  });

  it('formata horas com vírgula, CPF/CNPJ mascarados e saldo negativo sem escape', () => {
    const row = csv.slice(1).split('\r\n').find((r) => r.includes('João'))!.split(';');
    expect(row[0]).toBe('2026-11');
    expect(row[1]).toBe('11.222.333/0001-81');
    expect(row[5]).toBe('111.444.777-35');
    expect(row[6]).toBe('Fechado');
    const idx = (code: string) => 7 + PAYROLL_COLUMNS.findIndex((c) => c.code === code);
    expect(row[idx('HE50')]).toBe('1,50');
    expect(row[idx('BH_SALDO')]).toBe('-0,75');
    expect(row[idx('FERIAS_DIAS')]).toBe('0');
  });

  it('neutraliza injeção de fórmula e escapa ; e aspas em campos de texto', () => {
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"";""x"")"');
    expect(csv).toContain('"Filial; ""Centro"""');
  });
});
