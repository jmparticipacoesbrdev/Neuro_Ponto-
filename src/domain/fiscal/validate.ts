import 'server-only';
import { check, dhPattern, signatureLine, validDate, inpiNumber, idType } from './common';
import { kermit } from './afd';
import { isValidCpf } from '../validators/cpf';
import { isValidCnpj } from '../validators/cnpj';

// Reparse the actual bytes before signing. The AFD chain is checked against the
// preceding stored fiscal digest during generation, including partial date exports.
export function validateLayout(kind: 'AFD' | 'AEJ', bytes: Buffer) {
  const lines = bytes.toString('latin1').split('\r\n');
  check(
    lines.pop() === '' &&
      lines.pop() === signatureLine &&
      lines.length >= 2 &&
      lines.every((l) => /^[\x20-\x7e\xa0-\xff]+$/.test(l)),
    'Terminação ou registro de assinatura inválido.',
  );
  const trailer = lines.pop()!;
  if (kind === 'AFD') {
    const head = lines.shift()!;
    check(
      head.length === 302 &&
        head.startsWith('00000000011') &&
        isValidCnpj(head.slice(11, 25)) &&
        head.slice(189, 206) === inpiNumber(head.slice(189, 206)).padEnd(17) &&
        validDate(head.slice(206, 216)) &&
        validDate(head.slice(216, 226)) &&
        dhPattern.test(head.slice(226, 250)) &&
        head.slice(250, 253) === '004' &&
        head[253] === idType(head.slice(254, 268).trim()) &&
        kermit(head.slice(0, 298)) === head.slice(298),
      'Cabeçalho ou CRC do AFD inválido.',
    );
    const totals = Array<number>(8).fill(0);
    let last = 0;
    for (const row of lines) {
      const type = Number(row[9]);
      const nsr = Number(row.slice(0, 9));
      check(
        row.length === [0, 0, 331, 0, 73, 118, 36, 137][type] &&
          nsr > last &&
          /^\d{10}/.test(row) &&
          dhPattern.test(row.slice(10, 34)),
        'Registro AFD inválido.',
      );
      if (type === 7)
        check(
          isValidCpf(row.slice(35, 46)) &&
            dhPattern.test(row.slice(46, 70)) &&
            /^0[1-5][01][a-f0-9]{64}$/.test(row.slice(70)),
          'Marcação fiscal inválida.',
        );
      if (type < 6) check(kermit(row.slice(0, -4)) === row.slice(-4), 'CRC inválido.');
      totals[type]!++;
      last = nsr;
    }
    check(
      trailer ===
        '999999999' +
          totals
            .slice(2)
            .map((v) => String(v).padStart(9, '0'))
            .join('') +
          '9',
      'Totalizadores AFD inválidos.',
    );
    return;
  }

  const counts = Array<number>(9).fill(0);
  const staff = new Map<string, string>();
  const schedules = new Set<string>();
  const registered = new Set<string>();
  const pending = new Map<string, string>();
  let lastType = 0;
  for (const row of lines) {
    const f = row.split('|');
    const t = Number(f[0]);
    check(
      /^0[1-8]$/.test(f[0]!) &&
        t >= lastType &&
        (t === 4 || f.length === [0, 10, 4, 4, 0, 9, 3, 6, 7][t]),
      'Quantidade ou ordem de campos do AEJ inválida.',
    );
    lastType = t;
    counts[t]!++;
    const id = f[1]!;
    if (t === 1)
      check(
        id === '1' &&
          isValidCnpj(f[2]!) &&
          validDate(f[6]!) &&
          validDate(f[7]!) &&
          dhPattern.test(f[8]!) &&
          f[9] === '002',
        'Cabeçalho AEJ inválido.',
      );
    if (t === 2)
      check(id === '1' && f[2] === '3' && inpiNumber(f[3]!) === f[3], 'REP inválido no AEJ.');
    if (t === 3) {
      check(!staff.has(id) && isValidCpf(f[2]!) && f[3], 'Vínculo inválido.');
      staff.set(id, f[2]!);
    }
    if (t === 4) {
      check(
        !schedules.has(id) &&
          f.length >= 5 &&
          f.length % 2 === 1 &&
          /^\d{1,12}$/.test(f[2]!) &&
          f.slice(3).every((h) => /^([01]\d|2[0-3])[0-5]\d$/.test(h)),
        'Horário contratual inválido.',
      );
      schedules.add(id);
    }
    if (t >= 5 && t <= 7) check(staff.has(id), 'Vínculo inexistente no AEJ.');
    if (t === 5) {
      const [, , stamp, rep, action, seq, source, schedule, reason] = f;
      check(
        dhPattern.test(stamp!) &&
          ((source === 'O' && rep === '1') || (source === 'I' && !rep && reason)) &&
          /^[ESD]$/.test(action!) &&
          /^\d{1,3}$/.test(seq!) &&
          (action !== 'D' || reason) &&
          (action !== 'E' || seq !== '1' || schedules.has(schedule!)),
        'Tipo, motivo ou horário da marcação inválido.',
      );
      if (action === 'E') {
        check(!pending.has(id), 'Entrada sem saída anterior.');
        pending.set(id, seq!);
      } else if (action === 'S') {
        check(pending.get(id) === seq, 'Saída sem entrada correspondente.');
        pending.delete(id);
      }
    }
    if (t === 6) {
      check(f[2] && !registered.has(id), 'Matrícula inválida.');
      registered.add(id);
    }
    if (t === 7)
      check(
        validDate(f[3]!) &&
          /^[1-4]$/.test(f[2]!) &&
          (f[2] !== '3' || (/^\d{1,12}$/.test(f[4]!) && /^[12]$/.test(f[5]!))),
        'Evento AEJ inválido.',
      );
    if (t === 8) check(f[3] === idType(f[4]!) && f[5] && f[6], 'Desenvolvedor do PTRP inválido.');
  }
  check(
    !pending.size &&
      counts[1] === 1 &&
      counts[2] === 1 &&
      counts[8] === 1 &&
      staff.size &&
      trailer === '99|' + counts.slice(1).join('|'),
    'Pares ou totalizadores AEJ inválidos.',
  );
}
