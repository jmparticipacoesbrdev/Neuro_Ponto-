import 'server-only';
import {
  PAYROLL_COLUMNS,
  PAYROLL_CSV_FIXED_HEADER,
  PAYROLL_STATUS_LABEL,
  formatCnpjMask,
  formatCpfMask,
  toCentiHours,
  type ManagementKpis,
  type PayrollLine,
} from './payroll-export';

/**
 * Partes OOXML (SpreadsheetML) mínimas de um .xlsx com as abas "Folha" e "Resumo".
 * Só texto inline e números (sem fórmulas). A compactação ZIP fica na infraestrutura.
 */

export interface PayrollXlsxMeta {
  companyLegalName: string;
  companyCnpj: string;
  referenceMonth: string;
  branchName: string | null;
  generatedAtIso: string;
}

type Cell =
  | { kind: 'text'; value: string; bold?: boolean }
  /** Horas em centésimos inteiros (A09-02): o arquivo guarda exatamente o valor arredondado. */
  | { kind: 'hours'; centi: number }
  | { kind: 'int'; value: number }
  | { kind: 'percent'; value: number | null };

const STYLE_BOLD = 1;
const STYLE_HOURS = 2;
const STYLE_PERCENT = 3;

const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

function xmlEscape(value: string): string {
  return value
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function columnLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function hoursNumber(centi: number): string {
  return String(centi / 100);
}

function cellXml(cell: Cell, ref: string): string {
  switch (cell.kind) {
    case 'text':
      return `<c r="${ref}" t="inlineStr"${cell.bold ? ` s="${STYLE_BOLD}"` : ''}><is><t xml:space="preserve">${xmlEscape(cell.value)}</t></is></c>`;
    case 'hours':
      return `<c r="${ref}" s="${STYLE_HOURS}"><v>${hoursNumber(cell.centi)}</v></c>`;
    case 'int':
      return `<c r="${ref}"><v>${cell.value}</v></c>`;
    case 'percent':
      return cell.value === null
        ? `<c r="${ref}" t="inlineStr"><is><t>-</t></is></c>`
        : `<c r="${ref}" s="${STYLE_PERCENT}"><v>${cell.value / 100}</v></c>`;
  }
}

function sheetXml(rows: Cell[][], options: { freezeHeader: boolean; widths: number[] }): string {
  const body = rows
    .map((row, r) => {
      const cells = row.map((cell, c) => cellXml(cell, `${columnLetter(c)}${r + 1}`)).join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  const view = options.freezeHeader
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  const cols = options.widths.length
    ? `<cols>${options.widths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join('')}</cols>`
    : '';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `${view}${cols}<sheetData>${body}</sheetData></worksheet>`
  );
}

function payrollRows(lines: readonly PayrollLine[], meta: PayrollXlsxMeta): Cell[][] {
  const header: Cell[] = [
    ...PAYROLL_CSV_FIXED_HEADER.map((h): Cell => ({ kind: 'text', value: h, bold: true })),
    ...PAYROLL_COLUMNS.map((c): Cell => ({ kind: 'text', value: c.code, bold: true })),
  ];
  const cnpj = formatCnpjMask(meta.companyCnpj);
  return [
    header,
    ...lines.map((line): Cell[] => [
      { kind: 'text', value: meta.referenceMonth },
      { kind: 'text', value: cnpj },
      { kind: 'text', value: line.branchName },
      { kind: 'text', value: line.esocialRegistration ?? '' },
      { kind: 'text', value: line.employeeName },
      { kind: 'text', value: formatCpfMask(line.employeeCpf) },
      { kind: 'text', value: PAYROLL_STATUS_LABEL[line.status] },
      ...PAYROLL_COLUMNS.map((c): Cell =>
        c.unit === 'days'
          ? { kind: 'int', value: line.verbas[c.code] }
          : { kind: 'hours', centi: toCentiHours(line.verbas[c.code]) },
      ),
    ]),
  ];
}

function summaryRows(
  lines: readonly PayrollLine[],
  kpis: ManagementKpis,
  meta: PayrollXlsxMeta,
): Cell[][] {
  const text = (value: string, bold = false): Cell => ({ kind: 'text', value, bold });
  const rows: Cell[][] = [
    [text('Indicador', true), text('Valor', true)],
    [text('Empresa'), text(meta.companyLegalName)],
    [text('CNPJ'), text(formatCnpjMask(meta.companyCnpj))],
    [text('Competência'), text(meta.referenceMonth)],
    [text('Filial'), text(meta.branchName ?? 'Todas')],
    [text('Gerado em (UTC)'), text(meta.generatedAtIso)],
    [text('Espelhos fechados exportados'), { kind: 'int', value: kpis.closedTimesheetsCount }],
    [text('Espelhos não fechados (fora do arquivo)'), { kind: 'int', value: kpis.openTimesheetsCount }],
    [text('Absenteísmo'), { kind: 'percent', value: kpis.absenteeismPercent }],
    [text('Horas extras geradas 50% (h, indicador gerencial)'), { kind: 'hours', centi: toCentiHours(kpis.overtime50Minutes) }],
    [text('Horas extras geradas 100% (h, indicador gerencial)'), { kind: 'hours', centi: toCentiHours(kpis.overtime100Minutes) }],
    [text('Horas extras geradas total (h, indicador gerencial)'), { kind: 'hours', centi: toCentiHours(kpis.overtimeTotalMinutes) }],
    [text('Colaboradores com déficit de intrajornada'), { kind: 'int', value: kpis.intrajornadaAlerts }],
    [text('Colaboradores com déficit de interjornada'), { kind: 'int', value: kpis.interjornadaAlerts }],
    [text('Dias com marcações incompletas'), { kind: 'int', value: kpis.incompleteDays }],
    [],
    [text('Verba', true), text('Descrição', true), text('Total (h)', true), text('Total (min)', true)],
  ];
  // A09-02: o total em horas é a SOMA dos valores já arredondados de cada linha (igual à soma
  // do CSV e da aba Folha). O total em minutos é o exato, para conciliação com a apuração.
  for (const column of PAYROLL_COLUMNS) {
    const minutes = lines.reduce((acc, l) => acc + l.verbas[column.code], 0);
    if (column.unit === 'days') {
      rows.push([text(column.code), text(column.label), { kind: 'int', value: minutes }]);
      continue;
    }
    const centi = lines.reduce((acc, l) => acc + toCentiHours(l.verbas[column.code]), 0);
    rows.push([
      text(column.code),
      text(column.label),
      { kind: 'hours', centi },
      { kind: 'int', value: minutes },
    ]);
  }
  return rows;
}

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

export function buildPayrollXlsxParts(
  lines: readonly PayrollLine[],
  kpis: ManagementKpis,
  meta: PayrollXlsxMeta,
): Record<string, string> {
  const fixedWidths = [12, 20, 22, 14, 34, 16, 11];
  return {
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      '</Relationships>',
    'docProps/core.xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${xmlEscape(`Folha ${meta.referenceMonth}`)}</dc:title>` +
      '<dc:creator>Neuro Ponto</dc:creator>' +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${xmlEscape(meta.generatedAtIso)}</dcterms:created>` +
      '</cp:coreProperties>',
    'docProps/app.xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Neuro Ponto</Application></Properties>',
    'xl/workbook.xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Folha" sheetId="1" r:id="rId1"/><sheet name="Resumo" sheetId="2" r:id="rId2"/></sheets>' +
      '</workbook>',
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>',
    'xl/styles.xml': STYLES_XML,
    'xl/worksheets/sheet1.xml': sheetXml(payrollRows(lines, meta), {
      freezeHeader: true,
      widths: [...fixedWidths, ...PAYROLL_COLUMNS.map(() => 14)],
    }),
    'xl/worksheets/sheet2.xml': sheetXml(summaryRows(lines, kpis, meta), {
      freezeHeader: false,
      widths: [44, 48, 14],
    }),
  };
}
