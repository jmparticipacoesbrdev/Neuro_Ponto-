import { describe, expect, it } from 'vitest';
import {
  buildPayrollLines,
  computeManagementKpis,
  type PayrollSheetSource,
} from '@/domain/payroll/payroll-export';
import { buildPayrollXlsxParts } from '@/domain/payroll/payroll-xlsx';
import { computeVacationAlerts } from '@/domain/payroll/vacation-alerts';

const baseTotals = {
  expectedMinutes: 9600,
  nightClockMinutes: 0,
  nightExtensionMinutes: 0,
  nightReductionMinutes: 0,
  overtime50Minutes: 0,
  overtime100Minutes: 0,
  deficitMinutes: 0,
  payrollOvertime50Minutes: 90,
  payrollOvertime100Minutes: 0,
  payrollDeficitMinutes: 0,
  closingBankBalanceMinutes: 0,
  expiredPayoutMinutes: 0,
};

function sheet(name: string): PayrollSheetSource {
  return {
    timesheetId: `ts-${name}`,
    employeeId: `emp-${name}`,
    employeeName: name,
    employeeCpf: '11144477735',
    esocialRegistration: null,
    branchName: 'Matriz',
    referenceMonth: '2026-11',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    status: 'SIGNED',
    totals: baseTotals,
    snapshot: { bankEntries: [], days: [] },
  };
}

describe('buildPayrollXlsxParts — OOXML mínimo', () => {
  const lines = buildPayrollLines([sheet('Ana & <Bia>'), sheet('Caio\u0007')], []);
  const parts = buildPayrollXlsxParts(lines, computeManagementKpis(lines, { openTimesheetsCount: 1 }), {
    companyLegalName: 'Neuro Ponto LTDA',
    companyCnpj: '11222333000181',
    referenceMonth: '2026-11',
    branchName: null,
    generatedAtIso: '2026-12-16T12:00:00.000Z',
  });

  it('gera as partes obrigatórias do pacote', () => {
    expect(Object.keys(parts).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/app.xml',
      'docProps/core.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    expect(parts['xl/workbook.xml']).toContain('name="Folha"');
    expect(parts['xl/workbook.xml']).toContain('name="Resumo"');
  });

  it('escapa XML, remove caracteres de controle e grava horas como número', () => {
    const sheet1 = parts['xl/worksheets/sheet1.xml']!;
    expect(sheet1).toContain('Ana &amp; &lt;Bia&gt;');
    expect(sheet1).not.toContain('\u0007');
    expect(sheet1).toContain('<v>1.5</v>');
    expect(sheet1).toContain('<pane ySplit="1"');
    expect(sheet1).not.toMatch(/<f>/);
  });

  it('inclui no Resumo os espelhos não fechados e os indicadores', () => {
    const sheet2 = parts['xl/worksheets/sheet2.xml']!;
    expect(sheet2).toContain('Espelhos não fechados');
    expect(sheet2).toContain('11.222.333/0001-81');
    expect(sheet2).toContain('Neuro Ponto LTDA');
  });
});

describe('computeVacationAlerts — período concessivo (CLT art. 134/137)', () => {
  const employee = {
    employeeId: 'emp-1',
    employeeName: 'João',
    admissionDate: '2024-01-15',
    terminatedAt: null,
  };

  it('alerta período concessivo a vencer em até 60 dias sem férias cobrindo o direito', () => {
    // Aquisitivo 2024-01-15..2025-01-14, concessivo até 2026-01-14
    const alerts = computeVacationAlerts([employee], [], '2025-12-01', 60);
    expect(alerts).toEqual([
      {
        employeeId: 'emp-1',
        employeeName: 'João',
        acquisitionStart: '2024-01-15',
        acquisitionEnd: '2025-01-14',
        concessionLimit: '2026-01-14',
        pendingDays: 30,
        daysUntilLimit: 44,
        severity: 'DUE_SOON',
      },
    ]);
  });

  it('marca como vencido quando o limite passou e conta só férias gozadas dentro do concessivo', () => {
    const alerts = computeVacationAlerts(
      [employee],
      [
        {
          employeeId: 'emp-1',
          acquisitionStart: '2024-01-15',
          endDate: '2025-08-10',
          daysCount: 20,
          abonoPecuniarioDays: 0,
          entitledDays: 30,
        },
        {
          employeeId: 'emp-1',
          acquisitionStart: '2024-01-15',
          endDate: '2026-02-10',
          daysCount: 10,
          abonoPecuniarioDays: 0,
          entitledDays: 30,
        },
      ],
      '2026-03-01',
      60,
    );
    expect(alerts[0]).toMatchObject({
      acquisitionStart: '2024-01-15',
      pendingDays: 10,
      severity: 'EXPIRED',
    });
  });

  it('não alerta quando o direito foi coberto (dias + abono) ou o colaborador foi desligado', () => {
    const covered = computeVacationAlerts(
      [employee],
      [
        {
          employeeId: 'emp-1',
          acquisitionStart: '2024-01-15',
          endDate: '2025-06-20',
          daysCount: 20,
          abonoPecuniarioDays: 10,
          entitledDays: 30,
        },
      ],
      '2025-12-01',
      60,
    );
    expect(covered).toEqual([]);

    const terminated = computeVacationAlerts(
      [{ ...employee, terminatedAt: '2025-11-30' }],
      [],
      '2025-12-01',
      60,
    );
    expect(terminated).toEqual([]);
  });

  it('respeita direito reduzido (art. 130) informado nas férias aprovadas', () => {
    const alerts = computeVacationAlerts(
      [employee],
      [
        {
          employeeId: 'emp-1',
          acquisitionStart: '2024-01-15',
          endDate: '2025-06-20',
          daysCount: 24,
          abonoPecuniarioDays: 0,
          entitledDays: 24,
        },
      ],
      '2025-12-01',
      60,
    );
    expect(alerts).toEqual([]);
  });

  it('ignora ciclos ainda em aquisição e concessivos distantes', () => {
    expect(computeVacationAlerts([employee], [], '2024-06-01', 60)).toEqual([]);
    expect(computeVacationAlerts([employee], [], '2025-03-01', 60)).toEqual([]);
  });
});
