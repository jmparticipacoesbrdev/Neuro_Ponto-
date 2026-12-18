import 'server-only';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface PunchReceiptPdfInput {
  companyLegalName: string;
  companyCnpj: string;
  branchName: string;
  /** Fuso capturado no registro da batida (rep_fiscal_records.zone), nunca o fuso atual da filial. */
  branchTimezone: string;
  /** true quando o fuso foi reconstruído na implantação do REP-P (registro legado). */
  timeZoneReconstructed?: boolean;
  employeeFullName: string;
  employeeCpf: string;
  nsr: number;
  punchedAtUtc: string;
  source: string;
  verificationMethod: string;
  geofenceStatus: string;
  distanceMeters: number | null;
  integrityHash: string;
}

export interface TimesheetDayPdfRow {
  date: string;
  status: string;
  marks: string;
  expectedMinutes: number;
  workedMinutes: number;
  nightMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  flags: string[];
}

export interface MonthlyTimesheetPdfInput {
  companyLegalName: string;
  companyCnpj: string;
  branchName: string;
  branchTimezone: string;
  employeeFullName: string;
  employeeCpf: string;
  scheduleName: string;
  referenceMonth: string;
  status: string;
  closedAtUtc: string;
  signedAtUtc: string | null;
  signedCpf: string | null;
  integrityHash: string;
  totals: {
    expectedMinutes: number;
    workedMinutes: number;
    nightClockMinutes: number;
    nightReductionMinutes: number;
    overtime50Minutes: number;
    overtime100Minutes: number;
    deficitMinutes: number;
    bankCreditMinutes: number;
    bankDebitMinutes: number;
    bankBalanceMinutes: number;
    onCallStandbyMinutes: number;
  };
  days: readonly TimesheetDayPdfRow[];
}

export function formatReceiptTimeZone(zone: string, reconstructed: boolean): string {
  return reconstructed ? `${zone} (reconstruído na implantação)` : zone;
}

export function sanitizeWinAnsi(input: string): string {
  return input
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2022/g, '-')
    .replace(/\u00A0/g, ' ')
    // Mantem ASCII imprimivel (0x20-0x7E) e Latin-1 suplementar (0xA0-0xFF, inclui acentos PT-BR e ºª§°)
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

function formatCpf(cpf: string): string {
  const d = cpf.replace(/\D/g, '');
  if (d.length !== 11) return cpf;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

function formatCnpj(cnpj: string): string {
  const d = cnpj.replace(/\D/g, '');
  if (d.length !== 14) return cnpj;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

function formatNsr(nsr: number): string {
  return String(nsr).padStart(9, '0');
}

function formatHm(minutes: number): string {
  const sign = minutes < 0 ? '-' : '';
  const abs = Math.abs(Math.round(minutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${String(h).padStart(2, '0')}h${String(m).padStart(2, '0')}`;
}

function formatLocalDateTime(isoUtc: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: timezone,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(new Date(isoUtc));
  } catch {
    return isoUtc;
  }
}

function drawLabeledField(
  page: PDFPage,
  label: string,
  value: string,
  x: number,
  y: number,
  bold: PDFFont,
  regular: PDFFont,
  size = 10,
) {
  page.drawText(sanitizeWinAnsi(label), {
    x,
    y,
    size: size - 1,
    font: bold,
    color: rgb(0.32, 0.37, 0.45),
  });
  page.drawText(sanitizeWinAnsi(value), {
    x,
    y: y - 14,
    size,
    font: regular,
    color: rgb(0.06, 0.09, 0.16),
  });
}

export async function generatePunchReceiptPdf(
  input: PunchReceiptPdfInput,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(sanitizeWinAnsi(`Comprovante de Registro de Ponto - NSR ${formatNsr(input.nsr)}`));
  pdf.setAuthor('Neuro Ponto REP-P');
  pdf.setSubject('Comprovante de Registro de Ponto do Trabalhador - Portaria MTE nº 671/2021');
  pdf.setCreator('Neuro Ponto Server PDF Engine');

  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdf.embedFont(StandardFonts.Courier);

  const page = pdf.addPage([595.28, 841.89]); // A4
  const { width, height } = page.getSize();
  const margin = 48;

  // Cabecalho oficial
  page.drawRectangle({
    x: margin,
    y: height - 110,
    width: width - margin * 2,
    height: 62,
    color: rgb(0.07, 0.1, 0.19),
  });
  page.drawText(sanitizeWinAnsi('COMPROVANTE DE REGISTRO DE PONTO DO TRABALHADOR'), {
    x: margin + 16,
    y: height - 74,
    size: 13,
    font: fontBold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    sanitizeWinAnsi('Neuro Ponto REP-P - Conformidade Portaria MTE nº 671/2021'),
    {
      x: margin + 16,
      y: height - 94,
      size: 9,
      font: fontRegular,
      color: rgb(0.78, 0.83, 0.94),
    },
  );

  // Destaque NSR
  let y = height - 148;
  page.drawRectangle({
    x: margin,
    y: y - 18,
    width: width - margin * 2,
    height: 44,
    color: rgb(0.95, 0.96, 0.99),
    borderColor: rgb(0.82, 0.85, 0.93),
    borderWidth: 1,
  });
  page.drawText(sanitizeWinAnsi(`NSR: ${formatNsr(input.nsr)}`), {
    x: margin + 16,
    y: y - 2,
    size: 16,
    font: fontBold,
    color: rgb(0.18, 0.24, 0.56),
  });
  page.drawText(
    sanitizeWinAnsi(`Data/Hora (${input.branchTimezone}): ${formatLocalDateTime(input.punchedAtUtc, input.branchTimezone)}`),
    {
      x: margin + 200,
      y: y + 1,
      size: 10,
      font: fontBold,
      color: rgb(0.08, 0.12, 0.22),
    },
  );

  // Dados do Empregador
  y -= 54;
  page.drawText(sanitizeWinAnsi('DADOS DO EMPREGADOR'), {
    x: margin,
    y,
    size: 10,
    font: fontBold,
    color: rgb(0.18, 0.24, 0.56),
  });
  page.drawLine({
    start: { x: margin, y: y - 5 },
    end: { x: width - margin, y: y - 5 },
    thickness: 0.8,
    color: rgb(0.85, 0.88, 0.92),
  });

  y -= 26;
  drawLabeledField(page, 'Razão Social', input.companyLegalName, margin, y, fontBold, fontRegular);
  drawLabeledField(
    page,
    'CNPJ',
    formatCnpj(input.companyCnpj),
    margin + 320,
    y,
    fontBold,
    fontRegular,
  );

  y -= 40;
  drawLabeledField(page, 'Filial / Unidade', input.branchName, margin, y, fontBold, fontRegular);
  drawLabeledField(
    page,
    'Fuso Horário',
    formatReceiptTimeZone(input.branchTimezone, input.timeZoneReconstructed ?? false),
    margin + 320,
    y,
    fontBold,
    fontRegular,
  );

  // Dados do Trabalhador
  y -= 48;
  page.drawText(sanitizeWinAnsi('DADOS DO TRABALHADOR'), {
    x: margin,
    y,
    size: 10,
    font: fontBold,
    color: rgb(0.18, 0.24, 0.56),
  });
  page.drawLine({
    start: { x: margin, y: y - 5 },
    end: { x: width - margin, y: y - 5 },
    thickness: 0.8,
    color: rgb(0.85, 0.88, 0.92),
  });

  y -= 26;
  drawLabeledField(page, 'Nome Completo', input.employeeFullName, margin, y, fontBold, fontRegular);
  drawLabeledField(
    page,
    'CPF',
    formatCpf(input.employeeCpf),
    margin + 320,
    y,
    fontBold,
    fontRegular,
  );

  // Metadados tecnicos da marcacao
  y -= 48;
  page.drawText(sanitizeWinAnsi('METADADOS DA MARCAÇÃO E INTEGRIDADE'), {
    x: margin,
    y,
    size: 10,
    font: fontBold,
    color: rgb(0.18, 0.24, 0.56),
  });
  page.drawLine({
    start: { x: margin, y: y - 5 },
    end: { x: width - margin, y: y - 5 },
    thickness: 0.8,
    color: rgb(0.85, 0.88, 0.92),
  });

  y -= 26;
  drawLabeledField(
    page,
    'Origem / Método',
    `${input.source} (${input.verificationMethod})`,
    margin,
    y,
    fontBold,
    fontRegular,
  );
  const geoDesc =
    input.distanceMeters !== null
      ? `${input.geofenceStatus} (${input.distanceMeters}m)`
      : input.geofenceStatus;
  drawLabeledField(page, 'Cerca Eletrônica', geoDesc, margin + 320, y, fontBold, fontRegular);

  y -= 40;
  drawLabeledField(page, 'Carimbo UTC (ISO-8601)', input.punchedAtUtc, margin, y, fontBold, fontMono, 9);

  y -= 46;
  page.drawRectangle({
    x: margin,
    y: y - 34,
    width: width - margin * 2,
    height: 48,
    color: rgb(0.96, 0.97, 0.98),
    borderColor: rgb(0.82, 0.85, 0.9),
    borderWidth: 0.8,
  });
  page.drawText(sanitizeWinAnsi('HASH DE INTEGRIDADE SHA-256 (IMUTÁVEL):'), {
    x: margin + 12,
    y: y - 2,
    size: 8.5,
    font: fontBold,
    color: rgb(0.25, 0.3, 0.38),
  });
  page.drawText(sanitizeWinAnsi(input.integrityHash), {
    x: margin + 12,
    y: y - 20,
    size: 9.5,
    font: fontMono,
    color: rgb(0.06, 0.09, 0.16),
  });

  // Rodape legal
  page.drawText(
    sanitizeWinAnsi(
      'Documento gerado eletronicamente pelo servidor Neuro Ponto (REP-P). A integridade pode ser auditada via SHA-256 e NSR sequencial.',
    ),
    {
      x: margin,
      y: 52,
      size: 8,
      font: fontRegular,
      color: rgb(0.42, 0.46, 0.54),
    },
  );

  return pdf.save();
}

export async function generateMonthlyTimesheetPdf(
  input: MonthlyTimesheetPdfInput,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(
    sanitizeWinAnsi(`Espelho de Ponto Mensal - ${input.referenceMonth} - ${input.employeeFullName}`),
  );
  pdf.setAuthor('Neuro Ponto REP-P');
  pdf.setSubject(`Espelho de Ponto Mensal Competência ${input.referenceMonth}`);
  pdf.setCreator('Neuro Ponto Server PDF Engine');

  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdf.embedFont(StandardFonts.Courier);

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 36;

  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 40;

  const drawHeader = (p: PDFPage, isContinuation: boolean) => {
    p.drawRectangle({
      x: margin,
      y: pageHeight - 80,
      width: pageWidth - margin * 2,
      height: 44,
      color: rgb(0.07, 0.1, 0.19),
    });
    p.drawText(
      sanitizeWinAnsi(
        isContinuation
          ? `ESPELHO DE PONTO MENSAL (${input.referenceMonth}) - CONTINUAÇÃO`
          : `ESPELHO DE PONTO MENSAL - COMPETÊNCIA ${input.referenceMonth}`,
      ),
      {
        x: margin + 12,
        y: pageHeight - 57,
        size: 12,
        font: fontBold,
        color: rgb(1, 1, 1),
      },
    );
    p.drawText(
      sanitizeWinAnsi(`${input.companyLegalName} | CNPJ ${formatCnpj(input.companyCnpj)} | ${input.branchName}`),
      {
        x: margin + 12,
        y: pageHeight - 72,
        size: 8.5,
        font: fontRegular,
        color: rgb(0.8, 0.85, 0.94),
      },
    );
  };

  drawHeader(page, false);
  y = pageHeight - 98;

  // Bloco colaborador
  page.drawText(
    sanitizeWinAnsi(
      `Colaborador: ${input.employeeFullName}   |   CPF: ${formatCpf(input.employeeCpf)}   |   Escala: ${input.scheduleName}   |   Status: ${input.status}`,
    ),
    {
      x: margin,
      y,
      size: 8.5,
      font: fontBold,
      color: rgb(0.1, 0.14, 0.24),
    },
  );
  y -= 18;

  // Cabecalho da tabela diaria
  const cols = [
    { label: 'Data', x: margin + 4 },
    { label: 'Status', x: margin + 62 },
    { label: 'Marcações', x: margin + 132 },
    { label: 'Prev.', x: margin + 286 },
    { label: 'Trab.', x: margin + 328 },
    { label: 'Not.', x: margin + 370 },
    { label: 'Extra', x: margin + 410 },
    { label: 'Déf.', x: margin + 450 },
    { label: 'Alertas', x: margin + 490 },
  ];

  const drawTableHeader = (p: PDFPage, topY: number) => {
    p.drawRectangle({
      x: margin,
      y: topY - 12,
      width: pageWidth - margin * 2,
      height: 16,
      color: rgb(0.93, 0.95, 0.98),
    });
    for (const c of cols) {
      p.drawText(sanitizeWinAnsi(c.label), {
        x: c.x,
        y: topY - 8,
        size: 7.5,
        font: fontBold,
        color: rgb(0.2, 0.25, 0.35),
      });
    }
    return topY - 24;
  };

  y = drawTableHeader(page, y);

  for (let i = 0; i < input.days.length; i++) {
    const day = input.days[i]!;
    if (y < 145) {
      page = pdf.addPage([pageWidth, pageHeight]);
      drawHeader(page, true);
      y = drawTableHeader(page, pageHeight - 96);
    }

    if (i % 2 === 1) {
      page.drawRectangle({
        x: margin,
        y: y - 4,
        width: pageWidth - margin * 2,
        height: 14,
        color: rgb(0.98, 0.985, 0.995),
      });
    }

    const rowValues = [
      day.date,
      day.status.slice(0, 12),
      (day.marks || '-').slice(0, 32),
      formatHm(day.expectedMinutes),
      formatHm(day.workedMinutes),
      formatHm(day.nightMinutes),
      formatHm(day.overtimeMinutes),
      formatHm(day.deficitMinutes),
      day.flags.length > 0 ? day.flags.join(',').slice(0, 12) : '-',
    ];

    for (let c = 0; c < cols.length; c++) {
      page.drawText(sanitizeWinAnsi(rowValues[c]!), {
        x: cols[c]!.x,
        y,
        size: 7.2,
        font: c === 0 || c >= 3 ? fontMono : fontRegular,
        color: rgb(0.12, 0.16, 0.24),
      });
    }
    y -= 14.5;
  }

  // Se nao couber resumo + assinatura, cria nova pagina
  if (y < 175) {
    page = pdf.addPage([pageWidth, pageHeight]);
    drawHeader(page, true);
    y = pageHeight - 105;
  }

  y -= 10;
  page.drawRectangle({
    x: margin,
    y: y - 62,
    width: pageWidth - margin * 2,
    height: 70,
    color: rgb(0.95, 0.96, 0.99),
    borderColor: rgb(0.8, 0.84, 0.92),
    borderWidth: 0.8,
  });

  page.drawText(sanitizeWinAnsi('RESUMO CONSOLIDADO DA COMPETÊNCIA'), {
    x: margin + 10,
    y: y - 4,
    size: 8.5,
    font: fontBold,
    color: rgb(0.18, 0.24, 0.56),
  });

  const t = input.totals;
  page.drawText(
    sanitizeWinAnsi(
      `Previsto: ${formatHm(t.expectedMinutes)}   |   Trabalhado: ${formatHm(t.workedMinutes)}   |   Noturno: ${formatHm(t.nightClockMinutes)} (+${t.nightReductionMinutes}m red.)   |   Déficit: ${formatHm(t.deficitMinutes)}`,
    ),
    {
      x: margin + 10,
      y: y - 22,
      size: 8,
      font: fontRegular,
      color: rgb(0.1, 0.14, 0.22),
    },
  );
  page.drawText(
    sanitizeWinAnsi(
      `HE 50%: ${formatHm(t.overtime50Minutes)}   |   HE 100% (Folha): ${formatHm(t.overtime100Minutes)}   |   Banco (+${formatHm(t.bankCreditMinutes)} / -${formatHm(t.bankDebitMinutes)})   |   Saldo BH: ${formatHm(t.bankBalanceMinutes)}   |   Sobreaviso: ${formatHm(t.onCallStandbyMinutes)}`,
    ),
    {
      x: margin + 10,
      y: y - 38,
      size: 8,
      font: fontRegular,
      color: rgb(0.1, 0.14, 0.22),
    },
  );
  page.drawText(
    sanitizeWinAnsi(`Fechado em: ${formatLocalDateTime(input.closedAtUtc, input.branchTimezone)}   |   SHA-256: ${input.integrityHash}`),
    {
      x: margin + 10,
      y: y - 54,
      size: 7.2,
      font: fontMono,
      color: rgb(0.25, 0.3, 0.4),
    },
  );

  // Bloco de assinatura eletronica
  y -= 86;
  page.drawRectangle({
    x: margin,
    y: y - 44,
    width: pageWidth - margin * 2,
    height: 52,
    borderColor: rgb(0.75, 0.8, 0.88),
    borderWidth: 0.8,
  });

  if (input.signedAtUtc && input.signedCpf) {
    page.drawText(sanitizeWinAnsi('ASSINATURA ELETRÔNICA DO TRABALHADOR CONFIRMADA'), {
      x: margin + 10,
      y: y - 6,
      size: 8.5,
      font: fontBold,
      color: rgb(0.06, 0.45, 0.26),
    });
    page.drawText(
      sanitizeWinAnsi(
        `Titular: ${input.employeeFullName} | CPF confirmado: ${formatCpf(input.signedCpf)} | Data/Hora: ${formatLocalDateTime(input.signedAtUtc, input.branchTimezone)}`,
      ),
      {
        x: margin + 10,
        y: y - 22,
        size: 8,
        font: fontRegular,
        color: rgb(0.1, 0.14, 0.22),
      },
    );
    page.drawText(
      sanitizeWinAnsi(`Carimbo UTC: ${input.signedAtUtc}`),
      {
        x: margin + 10,
        y: y - 35,
        size: 7.5,
        font: fontMono,
        color: rgb(0.35, 0.4, 0.48),
      },
    );
  } else {
    page.drawText(sanitizeWinAnsi('AGUARDANDO ASSINATURA ELETRÔNICA DO TRABALHADOR'), {
      x: margin + 10,
      y: y - 10,
      size: 8.5,
      font: fontBold,
      color: rgb(0.65, 0.35, 0.05),
    });
    page.drawText(
      sanitizeWinAnsi(
        'O colaborador pode conferir e assinar eletronicamente este espelho pelo portal Neuro Ponto (/espelho).',
      ),
      {
        x: margin + 10,
        y: y - 28,
        size: 8,
        font: fontRegular,
        color: rgb(0.3, 0.35, 0.42),
      },
    );
  }

  return pdf.save();
}
