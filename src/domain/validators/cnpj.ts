const WEIGHTS_1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const WEIGHTS_2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;

export function isValidCnpj(cnpj: string): boolean {
  if (!/^[0-9]{14}$/.test(cnpj)) {
    return false;
  }

  if (/^([0-9])\1{13}$/.test(cnpj)) {
    return false;
  }

  const digits = Array.from(cnpj, (ch) => Number(ch));

  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += (digits[i] ?? 0) * (WEIGHTS_1[i] ?? 0);
  }
  const rem1 = sum % 11;
  const d1 = rem1 < 2 ? 0 : 11 - rem1;
  if (d1 !== digits[12]) {
    return false;
  }

  sum = 0;
  for (let i = 0; i < 13; i++) {
    sum += (digits[i] ?? 0) * (WEIGHTS_2[i] ?? 0);
  }
  const rem2 = sum % 11;
  const d2 = rem2 < 2 ? 0 : 11 - rem2;

  return d2 === digits[13];
}
