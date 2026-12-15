import { describe, expect, it } from 'vitest';
import { isValidCpf } from '@/domain/validators/cpf';
import { isValidCnpj } from '@/domain/validators/cnpj';

describe('CPF validator', () => {
  it('accepts valid 11-digit CPFs', () => {
    expect(isValidCpf('11144477735')).toBe(true);
    expect(isValidCpf('52998224725')).toBe(true);
    expect(isValidCpf('12345678909')).toBe(true);
  });

  it('rejects invalid check digits, wrong lengths, non-digits and repeated digits', () => {
    expect(isValidCpf('11144477736')).toBe(false);
    expect(isValidCpf('00000000000')).toBe(false);
    expect(isValidCpf('11111111111')).toBe(false);
    expect(isValidCpf('111.444.777-35')).toBe(false);
    expect(isValidCpf('1234567890')).toBe(false);
    expect(isValidCpf('')).toBe(false);
  });
});

describe('CNPJ validator', () => {
  it('accepts valid 14-digit CNPJs', () => {
    expect(isValidCnpj('11222333000181')).toBe(true);
    expect(isValidCnpj('04252011000110')).toBe(true);
  });

  it('rejects invalid check digits, wrong lengths, non-digits and repeated digits', () => {
    expect(isValidCnpj('11222333000182')).toBe(false);
    expect(isValidCnpj('00000000000000')).toBe(false);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(false);
    expect(isValidCnpj('1122233300018')).toBe(false);
    expect(isValidCnpj('')).toBe(false);
  });
});
