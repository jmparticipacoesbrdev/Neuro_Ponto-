import 'server-only';
import { isValidCpf } from '../validators/cpf';
import {
  check,
  dh,
  digits,
  field,
  file,
  latin,
  sha256,
  idType,
  validateEmployer,
  type Employer,
} from './common';

export interface RepRecord {
  nsr: number;
  kind: number;
  local_day: string;
  occurred_at: string;
  zone: string;
  details: Record<string, unknown>;
  previous_hash: string | null;
  fiscal_hash: string | null;
}

export function kermit(value: string) {
  let crc = 0;
  for (const byte of latin(value)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0x8408 : 0);
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function cpf(value: unknown) {
  check(typeof value === 'string' && isValidCpf(value), 'CPF inválido no AFD.');
  return value;
}

function record(row: RepRecord, cnpj: string) {
  const d = row.details;
  const date = dh(row.occurred_at, row.zone);
  check(row.local_day === date.slice(0, 10), 'Data local divergente no AFD.');
  const prefix = digits(row.nsr, 9) + row.kind + date;
  let body: string;
  switch (row.kind) {
    case 2:
      check(
        d.cnpj === cnpj && (!d.cno || /^\d{12}$/.test(String(d.cno))),
        'Empregador divergente.',
      );
      body =
        prefix +
        cpf(d.actorCpf).padStart(14, '0') +
        '1' +
        cnpj +
        String(d.cno ?? '').padEnd(14) +
        field(d.legalName, 150).padEnd(150) +
        field(d.location, 100).padEnd(100);
      break;
    case 4:
      body = prefix + dh(field(d.adjustedAt, 40), row.zone) + cpf(d.actorCpf);
      break;
    case 5:
      check(['I', 'A', 'E'].includes(String(d.operation)), 'Operação cadastral inválida.');
      body =
        prefix +
        d.operation +
        '0' +
        cpf(d.cpf) +
        field(d.name, 52).padEnd(52) +
        (d.extra ? field(d.extra, 4) : '').padEnd(4) +
        cpf(d.actorCpf);
      break;
    case 6:
      check(['02', '07', '08'].includes(String(d.event)), 'Evento REP-P inválido.');
      return prefix + d.event;
    case 7: {
      const collector = { WEB: '02', MOBILE: '01', TOTEM: '04' }[String(d.source)];
      check(
        collector && (!row.previous_hash || /^[0-9a-f]{64}$/.test(row.previous_hash)),
        'Coletor ou hash inválido.',
      );
      body = prefix + '0' + cpf(d.cpf) + date + collector + '0';
      const hash = sha256(latin(body + (row.previous_hash ?? '')));
      check(hash === row.fiscal_hash, 'Hash fiscal da marcação divergente.');
      return body + hash;
    }
    default:
      throw new Error('Unknown REP-P event');
  }
  return body + kermit(body);
}

export function generateAfdRepP(a: Employer, records: RepRecord[]) {
  validateEmployer(a);
  const header =
    '00000000011' +
    a.companyCnpj +
    (a.cno ?? '').padEnd(14) +
    field(a.companyLegalName, 150).padEnd(150) +
    a.inpi.padEnd(17) +
    a.start +
    a.end +
    a.generated +
    '004' +
    idType(a.developer) +
    a.developer.padEnd(14) +
    ' '.repeat(30);
  const lines = [header + kermit(header)];
  check(lines[0]!.length === 302, 'Cabeçalho AFD inválido.');
  const counts = Array<number>(8).fill(0);
  let last = 0;
  let prior: string | null = null;
  for (const row of records) {
    check(
      row.nsr > last && row.local_day >= a.start && row.local_day <= a.end,
      'NSR ou período divergente.',
    );
    if (row.nsr !== last + 1) prior = null; // recorte por data pode omitir NSRs de outro fuso
    if (row.kind === 7) {
      if (prior || row.nsr === 1) check(prior === row.previous_hash, 'Encadeamento AFD inválido.');
      prior = row.fiscal_hash;
    }
    const line = record(row, a.companyCnpj);
    check(
      line.length === [0, 0, 331, 0, 73, 118, 36, 137][row.kind],
      'Tamanho de registro AFD inválido.',
    );
    lines.push(line);
    counts[row.kind]!++;
    last = row.nsr;
  }
  lines.push(
    '999999999' +
      counts
        .slice(2)
        .map((n) => digits(n, 9))
        .join('') +
      '9',
  );
  return file(lines, counts[7]!, `AFD${a.inpi}${a.companyCnpj}REP_P.txt`);
}
