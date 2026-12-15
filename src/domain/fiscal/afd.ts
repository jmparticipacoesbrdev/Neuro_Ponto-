import 'server-only';
import { createHash } from 'node:crypto';

export interface AfdPunchRecord {
  nsr: number;
  punchedAtUtc: string;
  employeeCpf: string;
  source: 'WEB' | 'MOBILE' | 'TOTEM';
  integrityHash: string;
}

export interface GenerateAfdInput {
  companyCnpj: string;
  companyLegalName: string;
  repPIdentifier: string; // 17 digitos (numero registro INPI / identificador REP-P)
  periodStart: string;    // YYYY-MM-DD
  periodEnd: string;      // YYYY-MM-DD
  generatedAtUtc: string;
  timeZone: string;
  punches: AfdPunchRecord[];
}

export interface FiscalExportResult {
  content: string;
  recordCount: number;
  fileSha256: string;
}

function padRight(value: string, length: number): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\r\n]/g, ' ').slice(0, length).padEnd(length, ' ');
}

function padLeftDigits(value: string | number, length: number): string {
  return String(value).replace(/\D/g, '').slice(-length).padStart(length, '0');
}

/**
 * Formata timestamp UTC no fuso da filial como YYYY-MM-DDTHH:MM:SS±HHMM (padrao Portaria 671).
 */
export function formatIsoWithOffsetInTimeZone(utcIso: string, timeZone: string): string {
  const date = new Date(utcIso);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset',
  }).formatToParts(date);

  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
  const tzName = get('timeZoneName'); // ex: "GMT-03:00" ou "GMT"
  let offset = '+0000';
  const offMatch = /GMT([+-])(\d{2}):(\d{2})/.exec(tzName);
  if (offMatch) {
    offset = `${offMatch[1]}${offMatch[2]}${offMatch[3]}`;
  }

  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${offset}`;
}

/**
 * CRC-16/XMODEM (polinomio 0x1021) utilizado no cabecalho do AFD (Portaria MTE 671/2021).
 */
function crc16Hex(input: string): string {
  let crc = 0x0000;
  const bytes = Buffer.from(input, 'utf8');
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function collectorCode(source: AfdPunchRecord['source']): string {
  if (source === 'MOBILE') return '01';
  if (source === 'WEB') return '02';
  return '03'; // TOTEM / coletor fixo
}

/**
 * Gera o Arquivo Fonte de Dados (AFD) no layout oficial de REP-P da Portaria MTE nº 671/2021.
 */
export function generateAfdRepP(input: GenerateAfdInput): FiscalExportResult {
  const {
    companyCnpj,
    companyLegalName,
    repPIdentifier,
    periodStart,
    periodEnd,
    generatedAtUtc,
    timeZone,
    punches,
  } = input;

  const lines: string[] = [];

  // Registro Tipo 1 — Cabecalho REP-P (Portaria 671)
  const headerBody =
    '000000000' +
    '1' +
    '1' + // 1 = CNPJ
    padLeftDigits(companyCnpj, 14) +
    padRight('', 14) + // CNO/CAEPF vazio
    padRight(companyLegalName, 150) +
    padLeftDigits(repPIdentifier, 17) +
    periodStart +
    periodEnd +
    formatIsoWithOffsetInTimeZone(generatedAtUtc, timeZone) +
    '003' + // Versao layout Portaria 671
    '1' +   // Tipo fabricante (CNPJ)
    padLeftDigits(companyCnpj, 14) +
    padRight('', 30); // Modelo/identificacao complementar

  lines.push(`${headerBody}${crc16Hex(headerBody)}`);

  // Registros Tipo 7 — Marcacoes REP-P ordenadas por NSR
  const sortedPunches = [...punches].sort((a, b) => a.nsr - b.nsr);
  for (const p of sortedPunches) {
    const ts = formatIsoWithOffsetInTimeZone(p.punchedAtUtc, timeZone);
    const line7 =
      padLeftDigits(p.nsr, 9) +
      '7' +
      ts +
      padLeftDigits(p.employeeCpf, 12) +
      ts + // Data/hora de gravacao no REP-P
      collectorCode(p.source) +
      '0' + // 0 = online
      p.integrityHash.trim().toLowerCase().padEnd(64, '0').slice(0, 64);
    lines.push(line7);
  }

  // Registro Tipo 9 — Trailer com totalizadores por tipo (2, 3, 4, 5, 6, 7)
  const trailer =
    '999999999' +
    padLeftDigits(0, 9) + // Tipo 2
    padLeftDigits(0, 9) + // Tipo 3
    padLeftDigits(0, 9) + // Tipo 4
    padLeftDigits(0, 9) + // Tipo 5
    padLeftDigits(0, 9) + // Tipo 6
    padLeftDigits(sortedPunches.length, 9) + // Tipo 7
    '9';
  lines.push(trailer);

  const content = `${lines.join('\r\n')}\r\n`;
  const fileSha256 = createHash('sha256').update(content, 'utf8').digest('hex');

  return {
    content,
    recordCount: sortedPunches.length,
    fileSha256,
  };
}
