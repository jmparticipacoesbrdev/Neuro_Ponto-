'use client';

import Link from 'next/link';
import { Fragment, useId, useMemo, useState } from 'react';
import { formatMinutesAsHours } from '@/lib/formatters';
import { MONTHS_LONG, WEEKDAYS_SHORT, formatShortDate, weekdayOf } from '@/lib/request-labels';
import {
  IconArrowRight,
  IconCalendar,
  IconChevronDown,
  IconInfo,
  IconLayers,
  IconScale,
} from '@/components/icons';
import { Card, CardHeader, IconTile, PageHeader, inputClass } from '@/components/ui';

type EntryType = 'CREDIT' | 'DEBIT' | 'EXPIRATION_PAYOUT' | 'MANUAL_SETTLEMENT';

interface EntryView {
  id: string;
  entryType: EntryType;
  minutes: number;
  referenceMonth: string;
  expiresAt: string | null;
  createdAt: string;
  note: string | null;
}

interface MonthView {
  referenceMonth: string;
  totals: {
    overtime50Minutes: number;
    overtime100Minutes: number;
    payrollOvertime50Minutes: number;
    payrollOvertime100Minutes: number;
    deficitMinutes: number;
  };
  days: Array<{ shiftDate: string; status: string; overtimeMinutes: number; deficitMinutes: number }>;
}

interface BancoHorasClientProps {
  timeZone: string;
  currentMonth: string;
  balanceMinutes: number;
  policy: 'NONE' | 'BANK_6M' | 'BANK_12M';
  openLots: Array<{ referenceMonth: string; expiresAt: string; originalMinutes: number; remainingMinutes: number }>;
  entries: EntryView[];
  months: MonthView[];
}

const ENTRY_LABELS: Record<EntryType, string> = {
  CREDIT: 'Crédito de horas extras (50%)',
  DEBIT: 'Compensação de horas não trabalhadas',
  EXPIRATION_PAYOUT: 'Crédito vencido pago na folha',
  MANUAL_SETTLEMENT: 'Acerto feito pelo RH',
};

function signed(minutes: number): string {
  return `${minutes > 0 ? '+' : ''}${formatMinutesAsHours(minutes)}`;
}

function monthName(ym: string, short = false): string {
  const [y, m] = ym.split('-');
  const name = MONTHS_LONG[Number(m) - 1] ?? ym;
  if (short) return `${name.slice(0, 3).replace(/^./, (c) => c.toUpperCase())}`;
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}/${y}`;
}

function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Ordem cronológica do razão: por data de lançamento; no mesmo instante, créditos antes. */
function sortEntries(entries: EntryView[]): EntryView[] {
  return [...entries].sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      a.referenceMonth.localeCompare(b.referenceMonth) ||
      b.minutes - a.minutes,
  );
}

// ---------------------------------------------------------------------------
// Gráfico de evolução: uma série (saldo ao fim de cada mês), linha 2px, marcadores 8px,
// área até o zero, grade recessiva, dica ao passar o mouse e tabela para leitores de tela.
// ---------------------------------------------------------------------------
function BalanceChart({
  points,
  narrow = false,
}: {
  points: Array<{ month: string; balance: number; closed: boolean }>;
  narrow?: boolean;
}) {
  const areaId = useId();
  const [hover, setHover] = useState<number | null>(null);
  const W = narrow ? 340 : 640;
  const H = 240;
  const pad = narrow ? { l: 40, r: 14, t: 24, b: 32 } : { l: 52, r: 20, t: 24, b: 32 };
  const values = points.map((p) => p.balance / 60);
  const rawMin = Math.min(0, ...values);
  const rawMax = Math.max(0, ...values);
  const span = Math.max(rawMax - rawMin, 1);
  const step = [1, 2, 5, 10, 20, 50, 100].find((s) => span / s <= 5) ?? 200;
  const yMin = Math.floor(rawMin / step) * step;
  const yMax = Math.max(Math.ceil(rawMax / step) * step, yMin + step);
  const ticks: number[] = [];
  for (let v = yMin; v <= yMax + 1e-9; v += step) ticks.push(v);

  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const x = (i: number) => pad.l + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const y = (v: number) => pad.t + ((yMax - v) / (yMax - yMin)) * innerH;
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(p.balance / 60)}`).join(' ');
  const area = `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const last = points.length - 1;
  const active = hover ?? last;
  const ap = points[active]!;
  const tipW = 156;
  const tipX = Math.min(Math.max(x(active) - tipW / 2, pad.l), W - pad.r - tipW);
  const tipY = Math.max(y(ap.balance / 60) - 54, 2);

  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label={`Evolução do saldo: de ${signed(points[0]!.balance)} em ${monthName(points[0]!.month)} para ${signed(points[last]!.balance)} em ${monthName(points[last]!.month)}`}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={areaId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#2563eb" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#2563eb" stopOpacity="0.04" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={y(t)}
              y2={y(t)}
              stroke={t === 0 ? '#94a3b8' : '#e2e8f0'}
              strokeWidth={1}
              strokeDasharray={t === 0 ? undefined : '3 4'}
            />
            <text x={pad.l - 10} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#64748b">
              {t > 0 ? '+' : ''}
              {t}h
            </text>
          </g>
        ))}
        <path d={area} fill={`url(#${areaId})`} />
        <path d={line} fill="none" stroke="#2563eb" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hover !== null ? (
          <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="#94a3b8" strokeWidth={1} />
        ) : null}
        {points.map((p, i) => (
          <g key={p.month}>
            <circle
              cx={x(i)}
              cy={y(p.balance / 60)}
              r={i === active ? 5.5 : 4}
              fill={p.closed ? '#ffffff' : '#eff6ff'}
              stroke="#2563eb"
              strokeWidth={2}
              strokeDasharray={p.closed ? undefined : '2 2'}
            />
            <text x={x(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="#64748b">
              {monthName(p.month, true)}
            </text>
            <rect
              x={x(i) - innerW / Math.max(points.length, 1) / 2}
              y={pad.t}
              width={innerW / Math.max(points.length, 1)}
              height={innerH}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
              onClick={() => setHover(i)}
            />
          </g>
        ))}
        <g pointerEvents="none">
          <rect x={tipX} y={tipY} width={tipW} height={42} rx={8} fill="#0f172a" opacity={0.92} />
          <text x={tipX + 10} y={tipY + 17} fontSize="11" fill="#cbd5e1">
            {monthName(ap.month)}
            {ap.closed ? '' : ' · em aberto'}
          </text>
          <text x={tipX + 10} y={tipY + 33} fontSize="13" fontWeight="700" fill="#ffffff">
            Saldo {signed(ap.balance)}
          </text>
        </g>
      </svg>
      <div className="sr-only">
        <table>
          <caption>Saldo do banco de horas ao fim de cada mês</caption>
          <thead>
            <tr>
              <th scope="col">Mês</th>
              <th scope="col">Saldo</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.month}>
                <td>{monthName(p.month)}</td>
                <td>{signed(p.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function BancoHorasClient({
  timeZone,
  currentMonth,
  balanceMinutes,
  policy,
  openLots,
  entries,
  months,
}: BancoHorasClientProps) {
  const ordered = useMemo(() => sortEntries(entries), [entries]);
  const withBalance = useMemo(() => {
    let running = 0;
    return ordered.map((e) => {
      running += e.minutes;
      return { ...e, balanceAfter: running };
    });
  }, [ordered]);

  const entryMonths = useMemo(
    () => Array.from(new Set(ordered.map((e) => e.referenceMonth))).sort().reverse(),
    [ordered],
  );
  const [periodMonth, setPeriodMonth] = useState<string>(entryMonths[0] ?? 'ALL');
  const [kind, setKind] = useState<'ALL' | 'CREDIT' | 'DEBIT'>('ALL');
  const [query, setQuery] = useState('');
  const [chartRange, setChartRange] = useState<6 | 12>(6);
  const [expanded, setExpanded] = useState<string | null>(null);

  const inPeriod = withBalance.filter((e) => periodMonth === 'ALL' || e.referenceMonth === periodMonth);
  const credits = inPeriod.filter((e) => e.minutes > 0).reduce((a, e) => a + e.minutes, 0);
  const debits = inPeriod.filter((e) => e.minutes < 0).reduce((a, e) => a + e.minutes, 0);
  const visible = inPeriod
    .filter((e) => (kind === 'ALL' ? true : kind === 'CREDIT' ? e.minutes > 0 : e.minutes < 0))
    .filter((e) => {
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return `${ENTRY_LABELS[e.entryType]} ${e.note ?? ''} ${monthName(e.referenceMonth)}`.toLowerCase().includes(q);
    });

  // Saldo ao fim de cada mês da janela; meses sem fechamento mantêm o saldo anterior.
  const closedMonths = new Set(months.map((m) => m.referenceMonth));
  const chartPoints = Array.from({ length: chartRange }, (_, i) => addMonths(currentMonth, i - chartRange + 1)).map(
    (month) => ({
      month,
      balance: ordered.filter((e) => e.referenceMonth <= month).reduce((a, e) => a + e.minutes, 0),
      closed: closedMonths.has(month),
    }),
  );

  const lastUpdate = ordered.length > 0 ? ordered[ordered.length - 1]!.createdAt : null;
  const monthByRef = new Map(months.map((m) => [m.referenceMonth, m]));
  const policyText =
    policy === 'BANK_6M' ? '6 meses' : policy === 'BANK_12M' ? '12 meses' : null;

  // Dias que formaram o lançamento; igual na tabela e na lista do celular.
  const renderDetail = (e: EntryView) => {
    const detail = monthByRef.get(e.referenceMonth);
    const days = detail?.days.filter((d) => (e.minutes > 0 ? d.overtimeMinutes > 0 : d.deficitMinutes > 0)) ?? [];
    return (
      <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
        {e.note ? <p className="text-sm text-slate-600">{e.note}</p> : null}
        {detail && (e.entryType === 'CREDIT' || e.entryType === 'DEBIT') ? (
          <>
            <p className="mt-2 text-sm font-semibold text-slate-800">
              {e.minutes > 0 ? 'Dias com horas extras no mês' : 'Dias com horas a menos no mês'}
            </p>
            {days.length === 0 ? (
              <p className="text-sm text-slate-500">Nenhum dia no espelho.</p>
            ) : (
              <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {days.map((d) => (
                  <li key={d.shiftDate} className="flex justify-between gap-3 text-slate-600">
                    <span>
                      {formatShortDate(d.shiftDate)}{' '}
                      <span className="text-slate-500">{WEEKDAYS_SHORT[weekdayOf(d.shiftDate)]}</span>
                      {d.status === 'ABSENT' ? ' · falta' : ''}
                    </span>
                    <span
                      className={`font-mono font-semibold ${e.minutes > 0 ? 'text-emerald-700' : 'text-rose-700'}`}
                    >
                      {e.minutes > 0 ? signed(d.overtimeMinutes) : signed(-d.deficitMinutes)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {e.minutes > 0 && detail.totals.payrollOvertime100Minutes > 0 ? (
              <p className="mt-3 text-xs text-slate-500">
                Destes dias, {formatMinutesAsHours(detail.totals.payrollOvertime100Minutes)} de
                horas extras a 100% (domingos e feriados) foram pagas na folha e não entraram no
                banco.
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    );
  };
  const emptyText =
    entries.length === 0
      ? 'Nenhuma movimentação ainda. O banco é atualizado quando o RH fecha o mês.'
      : 'Nenhuma movimentação com esses filtros.';
  const dateOf = (e: EntryView) =>
    e.createdAt ? new Intl.DateTimeFormat('pt-BR', { timeZone }).format(new Date(e.createdAt)) : '—';

  return (
    <div className="flex flex-col gap-4 lg:gap-6">
      <PageHeader
        titleInAppBar
        icon={<IconLayers size={28} />}
        title="Banco de horas"
        subtitle="Acompanhe seus créditos, débitos e movimentações."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4">
        <Card as="div" className="flex items-start gap-4 p-5 max-lg:col-span-2 max-lg:items-center">
          <IconTile tone={balanceMinutes >= 0 ? 'green' : 'rose'}>
            <IconScale />
          </IconTile>
          <div>
            <p className="text-sm font-medium text-slate-600">Saldo atual</p>
            <p
              className={`mt-1 text-4xl font-extrabold tracking-tight tabular-nums lg:text-3xl ${
                balanceMinutes > 0 ? 'text-emerald-600' : balanceMinutes < 0 ? 'text-rose-600' : 'text-slate-900'
              }`}
            >
              {signed(balanceMinutes)}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {lastUpdate
                ? `Atualizado em ${new Intl.DateTimeFormat('pt-BR', { timeZone }).format(new Date(lastUpdate))}`
                : 'Sem movimentações ainda'}
            </p>
          </div>
        </Card>
        <Card as="div" className="flex items-start gap-3 p-3 lg:gap-4 lg:p-5">
          <span className="contents max-[22.5rem]:hidden">
            <IconTile tone="green">
              <span aria-hidden="true" className="text-xl font-bold">↑</span>
            </IconTile>
          </span>
          <div>
            <p className="text-sm font-medium text-slate-600">Créditos<span className="max-lg:hidden"> no período</span></p>
            <p className="mt-1 text-xl font-extrabold tracking-tight text-emerald-700 lg:text-3xl lg:text-emerald-600 tabular-nums">{signed(credits)}</p>
            <p className="mt-0.5 text-xs text-slate-500">{periodMonth === 'ALL' ? 'Todos os meses' : monthName(periodMonth)}</p>
          </div>
        </Card>
        <Card as="div" className="flex items-start gap-3 p-3 lg:gap-4 lg:p-5">
          <span className="contents max-[22.5rem]:hidden">
            <IconTile tone="rose">
              <span aria-hidden="true" className="text-xl font-bold">↓</span>
            </IconTile>
          </span>
          <div>
            <p className="text-sm font-medium text-slate-600">Débitos<span className="max-lg:hidden"> no período</span></p>
            <p className="mt-1 text-xl font-extrabold tracking-tight text-rose-700 lg:text-3xl lg:text-rose-600 tabular-nums">{signed(debits)}</p>
            <p className="mt-0.5 text-xs text-slate-500">{periodMonth === 'ALL' ? 'Todos os meses' : monthName(periodMonth)}</p>
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-6 max-lg:contents xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="p-4 lg:p-6" aria-labelledby="evolucao-titulo">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="evolucao-titulo" className="text-lg font-bold text-slate-900">
              Evolução do saldo
            </h2>
            <label className="flex items-center gap-2 text-sm text-slate-600">
              Período:
              <select
                value={chartRange}
                onChange={(e) => setChartRange(Number(e.target.value) as 6 | 12)}
                className={`${inputClass} !w-auto !py-1.5`}
              >
                <option value={6}>Últimos 6 meses</option>
                <option value={12}>Últimos 12 meses</option>
              </select>
            </label>
          </div>
          <div className="mt-4">
            {/* No celular o gráfico tem outra proporção, para as letras não encolherem. */}
            <div className="lg:hidden">
              <BalanceChart points={chartPoints} narrow />
            </div>
            <div className="hidden lg:block">
              <BalanceChart points={chartPoints} />
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Saldo ao fim de cada mês. Marcador tracejado: mês ainda não fechado pelo RH (repete o último saldo).
          </p>
        </Card>

        <Card className="flex flex-col p-4 max-lg:order-last lg:p-6" aria-labelledby="como-titulo">
          <CardHeader icon={<IconInfo />} title="Como o saldo é formado?" titleId="como-titulo" />
          <div className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600">
            <p>
              Em cada fechamento mensal, as <strong className="text-slate-800">horas extras de dias úteis (50%)</strong>{' '}
              entram como crédito e as <strong className="text-slate-800">horas não trabalhadas</strong> (atrasos,
              saídas antecipadas e faltas) são descontadas.
            </p>
            <p>Horas extras em domingos e feriados (100%) são pagas na folha e não entram no banco.</p>
            {policyText ? (
              <p>
                Cada crédito vence em {policyText}; o que não for compensado até lá é pago na folha.
              </p>
            ) : null}
          </div>
          {openLots.length > 0 ? (
            <div className="mt-4 rounded-xl bg-slate-50 p-3 text-sm">
              <p className="font-semibold text-slate-800">Próximos vencimentos</p>
              <ul className="mt-1 space-y-0.5 text-slate-600">
                {openLots.slice(0, 3).map((lot) => (
                  <li key={`${lot.referenceMonth}-${lot.expiresAt}`}>
                    {signed(lot.remainingMinutes)} de {monthName(lot.referenceMonth)} · vence em{' '}
                    {formatShortDate(lot.expiresAt)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Link
            href="/espelho"
            className="mt-auto flex items-center justify-between border-t border-slate-100 pt-4 text-sm font-semibold text-blue-700 hover:text-blue-800"
          >
            <span className="flex items-center gap-2">
              <IconCalendar size={18} /> Ver espelho de ponto
            </span>
            <IconArrowRight size={18} />
          </Link>
        </Card>
      </div>

      <Card className="overflow-hidden" aria-labelledby="mov-titulo">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 lg:p-6 lg:pb-4">
          <h2 id="mov-titulo" className="text-lg font-bold text-slate-900">
            Movimentações
          </h2>
          <div className="flex flex-wrap items-center gap-3 max-lg:grid max-lg:w-full max-lg:grid-cols-2">
            <label className="flex items-center gap-2 text-sm text-slate-600 max-lg:flex-col max-lg:items-start max-lg:gap-1">
              Período:
              <select
                value={periodMonth}
                onChange={(e) => setPeriodMonth(e.target.value)}
                className={`${inputClass} !py-1.5 max-lg:!px-2 lg:!w-auto`}
              >
                <option value="ALL">Todos</option>
                {entryMonths.map((m) => (
                  <option key={m} value={m}>
                    {monthName(m)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-600 max-lg:flex-col max-lg:items-start max-lg:gap-1">
              Tipo:
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as 'ALL' | 'CREDIT' | 'DEBIT')}
                className={`${inputClass} !py-1.5 max-lg:!px-2 lg:!w-auto`}
              >
                <option value="ALL">Todos</option>
                <option value="CREDIT">Créditos</option>
                <option value="DEBIT">Débitos</option>
              </select>
            </label>
            <input
              type="search"
              aria-label="Buscar por descrição"
              placeholder="Buscar por descrição"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={`${inputClass} !py-1.5 max-lg:col-span-2 lg:!w-56`}
            />
          </div>
        </div>

        <ul className="divide-y divide-slate-100 border-t border-slate-100 lg:hidden">
          {visible.length === 0 ? <li className="px-4 py-8 text-center text-sm text-slate-600">{emptyText}</li> : null}
          {visible.map((e) => {
            const isOpen = expanded === e.id;
            return (
              <li key={e.id} className={isOpen ? 'bg-blue-50/40' : ''}>
                <button
                  type="button"
                  onClick={() => setExpanded(isOpen ? null : e.id)}
                  aria-expanded={isOpen}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left"
                >
                  <IconCalendar className="shrink-0 text-slate-600" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-slate-900">{dateOf(e)}</span>
                    <span className="block text-sm text-slate-700">{ENTRY_LABELS[e.entryType]}</span>
                    <span className="block text-xs text-slate-600">
                      {monthName(e.referenceMonth)} · saldo {signed(e.balanceAfter)}
                      {e.expiresAt ? ` · vence em ${formatShortDate(e.expiresAt)}` : ''}
                    </span>
                  </span>
                  <span className={`text-lg font-bold tabular-nums ${e.minutes < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                    {signed(e.minutes)}
                  </span>
                  <IconChevronDown size={16} className={`shrink-0 text-slate-500 transition ${isOpen ? 'rotate-180' : ''}`} />
                </button>
                {isOpen ? <div className="px-4 pb-4">{renderDetail(e)}</div> : null}
              </li>
            );
          })}
        </ul>

        <div className="hidden overflow-x-auto lg:block" tabIndex={0} role="region" aria-label="Movimentações do banco de horas">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-6 py-3">Data</th>
                <th scope="col" className="px-4 py-3">Descrição</th>
                <th scope="col" className="px-4 py-3 text-right">Crédito</th>
                <th scope="col" className="px-4 py-3 text-right">Débito</th>
                <th scope="col" className="px-4 py-3 text-right">Saldo</th>
                <th scope="col" className="px-6 py-3 text-center">Detalhe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center text-slate-500">
                    {emptyText}
                  </td>
                </tr>
              ) : null}
              {visible.map((e) => {
                const isOpen = expanded === e.id;
                return (
                  <Fragment key={e.id}>
                    <tr className={isOpen ? 'bg-blue-50/40' : 'hover:bg-slate-50/60'}>
                      <td className="whitespace-nowrap px-6 py-3.5 text-slate-700">
                        {dateOf(e)}
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-medium text-slate-900">{ENTRY_LABELS[e.entryType]}</p>
                        <p className="text-xs text-slate-500">
                          Referente a {monthName(e.referenceMonth).toLowerCase()}
                          {e.expiresAt ? ` · vence em ${formatShortDate(e.expiresAt)}` : ''}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono font-semibold tabular-nums text-emerald-700">
                        {e.minutes > 0 ? signed(e.minutes) : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono font-semibold tabular-nums text-rose-700">
                        {e.minutes < 0 ? signed(e.minutes) : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {signed(e.balanceAfter)}
                      </td>
                      <td className="px-6 py-3.5 text-center">
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : e.id)}
                          aria-expanded={isOpen}
                          aria-label={`${isOpen ? 'Ocultar' : 'Ver'} detalhe: ${ENTRY_LABELS[e.entryType]}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-blue-600 hover:bg-blue-50"
                        >
                          <IconChevronDown size={18} className={`transition ${isOpen ? 'rotate-180' : ''}`} />
                        </button>
                      </td>
                    </tr>
                    {isOpen ? (
                      <tr className="bg-blue-50/40">
                        <td colSpan={6} className="px-6 pb-5 pt-1">
                          {renderDetail(e)}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
