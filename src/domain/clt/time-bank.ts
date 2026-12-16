import 'server-only';

export type TimeBankPolicy = 'NONE' | 'BANK_6M' | 'BANK_12M';

export type TimeBankEntryType =
  | 'CREDIT'
  | 'DEBIT'
  | 'EXPIRATION_PAYOUT'
  | 'MANUAL_SETTLEMENT';

export interface TimeBankLedgerEntry {
  id?: string;
  entryType: TimeBankEntryType;
  minutes: number; // positivo em CREDIT, negativo em DEBIT/EXPIRATION_PAYOUT/MANUAL_SETTLEMENT
  referenceMonth: string;
  expiresAt: string | null; // YYYY-MM-DD obrigatorio em CREDIT
  createdAt?: string;
  note?: string | null;
}

export interface OpenCreditLot {
  referenceMonth: string;
  expiresAt: string;
  originalMinutes: number;
  remainingMinutes: number;
}

export interface NewTimeBankEntryDraft {
  entryType: TimeBankEntryType;
  minutes: number;
  expiresAt: string | null;
  note: string;
}

export interface EvaluateTimeBankInput {
  policy: TimeBankPolicy;
  referenceMonth: string;
  periodEnd: string; // YYYY-MM-DD
  overtime50Minutes: number;
  overtime100Minutes: number;
  deficitMinutes: number;
  historicalEntries: TimeBankLedgerEntry[];
}

export interface EvaluateTimeBankResult {
  policy: TimeBankPolicy;
  openingBalanceMinutes: number;
  closingBalanceMinutes: number;
  payrollOvertime50Minutes: number;
  payrollOvertime100Minutes: number;
  payrollDeficitMinutes: number;
  expiredPayoutMinutes: number;
  newLedgerEntries: NewTimeBankEntryDraft[];
  openLots: OpenCreditLot[];
}

export function addMonthsToIsoDate(isoDate: string, monthsToAdd: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date: ${isoDate}`);
  }
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);

  const targetMonthTotal = year * 12 + monthIdx + monthsToAdd;
  const targetYear = Math.floor(targetMonthTotal / 12);
  const targetMonthIdx = targetMonthTotal % 12;

  // Ultimo dia do mes destino (clamping: 31 Dez + 6m -> 30 Jun)
  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetYear, targetMonthIdx + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  return `${String(targetYear).padStart(4, '0')}-${String(targetMonthIdx + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Reconstroi os lotes de credito ainda abertos aplicando todos os debitos/baixas historicas em ordem FIFO.
 */
export function reconstructOpenCreditLots(
  historicalEntries: TimeBankLedgerEntry[],
): OpenCreditLot[] {
  const ordered = [...historicalEntries].sort((a, b) => {
    const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (tA !== tB) return tA - tB;
    // Uma transação grava todos os lançamentos com o mesmo timestamp.
    if (a.referenceMonth === b.referenceMonth) {
      return Number(a.entryType === 'CREDIT') - Number(b.entryType === 'CREDIT');
    }
    return a.referenceMonth.localeCompare(b.referenceMonth);
  });

  const lots: OpenCreditLot[] = [];
  let pendingNegative = 0;

  for (const entry of ordered) {
    if (entry.entryType === 'CREDIT' && entry.minutes > 0 && entry.expiresAt) {
      let remaining = entry.minutes;
      if (pendingNegative > 0) {
        const offset = Math.min(remaining, pendingNegative);
        remaining -= offset;
        pendingNegative -= offset;
      }
      if (remaining > 0) {
        lots.push({
          referenceMonth: entry.referenceMonth,
          expiresAt: entry.expiresAt,
          originalMinutes: entry.minutes,
          remainingMinutes: remaining,
        });
      }
    } else if (entry.minutes < 0) {
      let toConsume = Math.abs(entry.minutes);
      // FIFO: ordena lotes por expiresAt mais antigo primeiro
      lots.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
      for (const lot of lots) {
        if (toConsume <= 0) break;
        if (lot.remainingMinutes <= 0) continue;
        const take = Math.min(lot.remainingMinutes, toConsume);
        lot.remainingMinutes -= take;
        toConsume -= take;
      }
      if (toConsume > 0) {
        pendingNegative += toConsume;
      }
    }
  }

  return lots
    .filter((l) => l.remainingMinutes > 0)
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
}

export function evaluateTimeBankMonth(
  input: EvaluateTimeBankInput,
): EvaluateTimeBankResult {
  const {
    policy,
    referenceMonth,
    periodEnd,
    overtime50Minutes,
    overtime100Minutes,
    deficitMinutes,
    historicalEntries,
  } = input;

  const openingBalanceMinutes = historicalEntries.reduce(
    (acc, e) => acc + e.minutes,
    0,
  );

  // HE 100% (folgas/feriados) vai SEMPRE direto para folha de pagamento
  const payrollOvertime100Minutes = overtime100Minutes;

  if (policy === 'NONE') {
    return {
      policy,
      openingBalanceMinutes,
      closingBalanceMinutes: openingBalanceMinutes,
      payrollOvertime50Minutes: overtime50Minutes,
      payrollOvertime100Minutes,
      payrollDeficitMinutes: deficitMinutes,
      expiredPayoutMinutes: 0,
      newLedgerEntries: [],
      openLots: reconstructOpenCreditLots(historicalEntries),
    };
  }

  const openLots = reconstructOpenCreditLots(historicalEntries).map((l) => ({ ...l }));
  const newLedgerEntries: NewTimeBankEntryDraft[] = [];

  // 1. Debitos do mes abatem primeiro os lotes mais antigos (FIFO)
  if (deficitMinutes > 0) {
    let toConsume = deficitMinutes;
    for (const lot of openLots) {
      if (toConsume <= 0) break;
      const take = Math.min(lot.remainingMinutes, toConsume);
      lot.remainingMinutes -= take;
      toConsume -= take;
    }

    newLedgerEntries.push({
      entryType: 'DEBIT',
      minutes: -deficitMinutes,
      expiresAt: null,
      note: `Compensacao de deficit referente a ${referenceMonth}`,
    });
  }

  // 2. Lotes com vencimento <= periodEnd ainda com saldo viram EXPIRATION_PAYOUT (pagos em folha HE 50%)
  let expiredPayoutMinutes = 0;
  for (const lot of openLots) {
    if (lot.remainingMinutes > 0 && lot.expiresAt <= periodEnd) {
      expiredPayoutMinutes += lot.remainingMinutes;
      lot.remainingMinutes = 0;
    }
  }

  if (expiredPayoutMinutes > 0) {
    newLedgerEntries.push({
      entryType: 'EXPIRATION_PAYOUT',
      minutes: -expiredPayoutMinutes,
      expiresAt: null,
      note: `Baixa de credito vencido ate ${periodEnd} transferido para folha (HE 50%)`,
    });
  }

  // 3. HE 50% do mes entra como novo lote CREDIT com vencimento 6m ou 12m
  const expiryMonths = policy === 'BANK_12M' ? 12 : 6;
  const activeLots = openLots.filter((l) => l.remainingMinutes > 0);

  if (overtime50Minutes > 0) {
    const expiresAt = addMonthsToIsoDate(periodEnd, expiryMonths);
    newLedgerEntries.push({
      entryType: 'CREDIT',
      minutes: overtime50Minutes,
      expiresAt,
      note: `Credito HE 50% referente a ${referenceMonth} (vencimento ${expiresAt})`,
    });
    const outstanding = Math.max(0, deficitMinutes - openingBalanceMinutes);
    if (overtime50Minutes > outstanding) activeLots.push({
      referenceMonth,
      expiresAt,
      originalMinutes: overtime50Minutes,
      remainingMinutes: overtime50Minutes - outstanding,
    });
  }

  const ledgerDelta = newLedgerEntries.reduce((acc, e) => acc + e.minutes, 0);
  const closingBalanceMinutes = openingBalanceMinutes + ledgerDelta;

  return {
    policy,
    openingBalanceMinutes,
    closingBalanceMinutes,
    payrollOvertime50Minutes: expiredPayoutMinutes,
    payrollOvertime100Minutes,
    payrollDeficitMinutes: 0,
    expiredPayoutMinutes,
    newLedgerEntries,
    openLots: activeLots.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)),
  };
}
