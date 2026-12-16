import { validateLayout } from '@/domain/fiscal/validate';
import { expect, it } from 'vitest';
import { generateAfdRepP, kermit, type RepRecord } from '@/domain/fiscal/afd';
import { generateAej, type Employment } from '@/domain/fiscal/aej';
import { dh, inpiNumber, latin, sha256, signatureLine } from '@/domain/fiscal/common';

const employer = {
  companyCnpj: '11222333000181',
  companyLegalName: 'Soluções Ltda',
  inpi: '5120221234567',
  developer: '11144477735',
  developerName: 'Desenvolvedor Teste',
  email: 'dev@example.test',
  start: '2026-12-01',
  end: '2026-12-31',
  generated: '2026-12-31T17:00:00-0300',
};
const stamp = '2026-12-15T08:00:00-0300';
const body = '0000000017' + stamp + '011144477735' + stamp + '020';
const record: RepRecord = {
  nsr: 1,
  kind: 7,
  local_day: '2026-12-15',
  zone: 'America/Sao_Paulo',
  occurred_at: '2026-12-15T11:00:59Z',
  details: { cpf: '11144477735', source: 'WEB' },
  previous_hash: null,
  fiscal_hash: sha256(latin(body)),
};

it('checks the MTE CRC vector, Latin-1 byte positions, collector, chained hash and trailer', () => {
  expect(kermit('123456789')).toBe('2189');
  const second = {
    ...record,
    nsr: 2,
    previous_hash: record.fiscal_hash,
    fiscal_hash: sha256(latin('000000002' + body.slice(9) + record.fiscal_hash)),
  };
  const f = generateAfdRepP(employer, [record, second]);
  const rows = f.bytes.toString('latin1').split('\r\n');
  expect(rows.map((x) => x.length)).toEqual([302, 137, 137, 64, 100, 0]);
  expect(rows[0]!.slice(39, 189).trim()).toBe('Soluções Ltda');
  expect(rows[0]!.slice(189, 206)).toBe('5120221234567    ');
  expect(rows[0]!.slice(250, 268)).toBe('004211144477735   ');
  expect(rows[0]!.slice(298)).toBe(kermit(rows[0]!.slice(0, 298)));
  expect(rows[1]).toBe(body + record.fiscal_hash);
  expect(rows[2]!.slice(-64)).toBe(second.fiscal_hash);
  expect(rows[3]!.slice(-10)).toBe('0000000029');
  expect(rows[4]).toBe(signatureLine);
  expect(f.filename).toBe('AFD512022123456711222333000181REP_P.txt');
  expect(f.fileSha256).toBe(sha256(f.bytes));
  expect(() => generateAfdRepP(employer, [record, { ...second, previous_hash: null }])).toThrow();
  expect(() => generateAfdRepP(employer, [{ ...record, fiscal_hash: 'a'.repeat(64) }])).toThrow();
});

it('handles additional REP-P events without inventing NSRs', () => {
  const events = [
    {
      kind: 2,
      details: {
        cnpj: employer.companyCnpj,
        actorCpf: '11144477735',
        legalName: 'A',
        location: 'MS',
      },
    },
    { kind: 4, details: { adjustedAt: record.occurred_at, actorCpf: '11144477735' } },
    {
      kind: 5,
      details: { operation: 'I', cpf: '11144477735', name: 'José', actorCpf: '11144477735' },
    },
    { kind: 6, details: { event: '07' } },
  ];
  const f = generateAfdRepP(
    employer,
    events.map((e, i) => ({ ...record, ...e, nsr: i + 1, fiscal_hash: null })),
  );
  expect(
    f.bytes
      .toString('latin1')
      .split('\r\n')
      .map((x) => x.length),
  ).toEqual([302, 331, 73, 118, 36, 64, 100, 0]);
});

it('preserves local dates in different branches and rejects placeholders and invalid dates', () => {
  expect(dh('2027-01-01T03:30:59Z', 'America/Campo_Grande')).toBe('2026-12-31T23:30:00-0400');
  expect(dh('2027-01-01T03:30:59Z', 'America/Sao_Paulo')).toBe('2027-01-01T00:30:00-0300');
  expect(inpiNumber('BR 51 2022 123456-7')).toBe(employer.inpi);
  expect(() => inpiNumber('99999999999999999')).toThrow();
  expect(() => generateAfdRepP({ ...employer, end: '2026-02-30' }, [])).toThrow();
});

const employee: Employment = {
  cpf: '11144477735',
  name: 'João',
  schedule: {
    scheduleType: '5x2',
    entryTime: '08:00',
    exitTime: '17:00',
    dailyExpectedMinutes: 480,
    breakMinutes: 60,
    tolerancePerPunchMinutes: 5,
    toleranceDailyMinutes: 10,
    config: { breakStartTime: '12:00', breakEndTime: '13:00' },
  },
  marks: [
    { stamp, type: 'E', pair: 1, source: 'O' },
    { stamp, type: 'D', pair: 0, source: 'O', reason: 'Duplicidade' },
    { stamp: employer.generated, type: 'S', pair: 1, source: 'I', reason: 'Ajuste aprovado' },
  ],
  events: [
    { type: '2', date: '2026-12-16' },
    { type: '3', date: employer.end, minutes: -60 },
  ],
};
it('checks AEJ 002 fields, origin, sequence per pair, movements and counts', () => {
  const rows = generateAej(employer, [employee]).bytes.toString('latin1').split('\r\n');
  expect(rows).toEqual([
    '01|1|11222333000181|||Soluções Ltda|2026-12-01|2026-12-31|2026-12-31T17:00:00-0300|002',
    '02|1|3|5120221234567',
    '03|1|11144477735|João',
    '04|H1|480|0800|1200|1300|1700',
    '05|1|' + stamp + '|1|E|1|O|H1|',
    '05|1|' + stamp + '|1|D|0|O||Duplicidade',
    '05|1|' + employer.generated + '||S|1|I||Ajuste aprovado',
    '07|1|2|2026-12-16||',
    '07|1|3|2026-12-31|60|2',
    '08|Neuro Ponto PTRP|0.1.0|2|11144477735|Desenvolvedor Teste|dev@example.test',
    '99|1|1|1|1|3|0|2|1',
    signatureLine,
    '',
  ]);
  expect(() => generateAej(employer, [employee, employee])).toThrow(/eSocial/);
  expect(() => generateAej(employer, [{ ...employee, name: 'Ana|Silva' }])).toThrow();
  const two = generateAej(
    employer,
    ['MAT1', 'MAT2'].map((registration) => ({ ...employee, registration })),
  );
  expect(two.bytes.toString('latin1')).toContain('06|1|MAT1\r\n06|2|MAT2');
});

it('fails closed on corrupted trailers, CRC, markup or line endings', () => {
  const afd = generateAfdRepP(employer, [record]).bytes;
  const aej = generateAej(employer, [employee]).bytes;
  validateLayout('AFD', afd);
  validateLayout('AEJ', aej);
  const damaged = Buffer.from(afd);
  damaged[39] = 90;
  expect(() => validateLayout('AFD', damaged)).toThrow(/CRC/);
  for (const [before, after] of [
    ['99|1', '99|9'],
    ['|S|1|', '|S|2|'],
    ['\r\n', '\n'],
    ['|002', '|001'],
  ]) {
    expect(() =>
      validateLayout('AEJ', latin(aej.toString('latin1').replace(before!, after!))),
    ).toThrow();
  }
});
