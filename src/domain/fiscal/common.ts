import 'server-only';
import { createHash } from 'node:crypto';
import { isValidCpf } from '../validators/cpf';
import { isValidCnpj } from '../validators/cnpj';

export class FiscalError extends Error {}
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new FiscalError(message);
}

export const signatureLine = 'ASSINATURA_DIGITAL_EM_ARQUIVO_P7S'.padEnd(100);
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const latin = (value: string) => Buffer.from(value, 'latin1');
export const dhPattern = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:00[+-]\d{4}$/;

export function field(value: unknown, max: number) {
  check(
    typeof value === 'string' &&
      value.trim() &&
      value.trim().length <= max &&
      /^[\x20-\x7e\xa0-\xff]+$/.test(value) &&
      !value.includes('|'),
    'Campo fiscal vazio, longo demais ou incompatível com ISO-8859-1.',
  );
  return value.trim();
}

export function digits(n: number, size: number) {
  check(Number.isSafeInteger(n) && n >= 0 && n < 10 ** size, 'Número fora do tamanho do leiaute.');
  return String(n).padStart(size, '0');
}

export function inpiNumber(input: string) {
  const id = input.toUpperCase().replace(/^BR/, '').replace(/[ .-]/g, '');
  check(
    /^51(?:19|20)\d{9}$/.test(id) && Number(id.slice(2, 6)) <= new Date().getUTCFullYear(),
    'Informe o registro de programa de computador do INPI.',
  );
  return id;
}

export function idType(id: string) {
  check(isValidCpf(id) || isValidCnpj(id), 'CPF ou CNPJ do desenvolvedor inválido.');
  return id.length === 14 ? '1' : '2';
}

export function validDate(s: string) {
  const d = new Date(s + 'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
export function dh(instant: string, zone: string) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    });
    formatters.set(zone, formatter);
  }
  const p = Object.fromEntries(
    formatter.formatToParts(new Date(instant)).map((v) => [v.type, v.value]),
  );
  const offset = p.timeZoneName!.replace('GMT', '').replace(':', '') || '+0000';
  const value = `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00${offset}`;
  check(dhPattern.test(value), 'Fuso ou instante inválido.');
  return value;
}

export interface Employer {
  companyCnpj: string;
  companyLegalName: string;
  inpi: string;
  developer: string;
  start: string;
  end: string;
  generated: string;
  cno?: string;
}

export function validateEmployer(a: Employer) {
  check(
    isValidCnpj(a.companyCnpj) && inpiNumber(a.inpi) === a.inpi,
    'Identificação fiscal inválida.',
  );
  check(
    validDate(a.start) && validDate(a.end) && a.start <= a.end && dhPattern.test(a.generated),
    'Período fiscal inválido.',
  );
  check(!a.cno || /^\d{12}$/.test(a.cno), 'CNO inválido.');
  field(a.companyLegalName, 150);
  idType(a.developer);
}

export function file(lines: string[], count: number, filename: string) {
  check(
    lines.every((l) => /^[\x20-\x7e\xa0-\xff]+$/.test(l)),
    'Conteúdo fiscal inválido.',
  );
  const bytes = latin([...lines, signatureLine, ''].join('\r\n'));
  return { bytes, recordCount: count, filename, fileSha256: sha256(bytes) };
}
