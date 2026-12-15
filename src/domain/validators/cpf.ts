export function isValidCpf(cpf: string): boolean {
  if (!/^[0-9]{11}$/.test(cpf)) {
    return false;
  }

  if (/^([0-9])\1{10}$/.test(cpf)) {
    return false;
  }

  const digits = Array.from(cpf, (ch) => Number(ch));

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += (digits[i] ?? 0) * (10 - i);
  }
  const rem1 = (sum * 10) % 11;
  const d1 = rem1 === 10 ? 0 : rem1;
  if (d1 !== digits[9]) {
    return false;
  }

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += (digits[i] ?? 0) * (11 - i);
  }
  const rem2 = (sum * 10) % 11;
  const d2 = rem2 === 10 ? 0 : rem2;

  return d2 === digits[10];
}
