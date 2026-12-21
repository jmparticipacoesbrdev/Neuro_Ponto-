'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { formatCnpj, formatCpf, formatDateTimeInTimeZone, formatMinutesAsHours } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';
import { FLAG_LABELS, MONTHS_LONG, WEEKDAYS_SHORT, minuteToClock, weekdayOf } from '@/lib/request-labels';
import {
  IconAlert,
  IconCalendar,
  IconCheckCircle,
  IconClock,
  IconDownload,
  IconFileText,
  IconInfo,
  IconPencil,
  IconPrinter,
  IconScale,
  IconZap,
} from '@/components/icons';
import { Card, PageHeader, Pill, StatCard, buttonPrimary, buttonSecondary, inputClass, type PillTone } from '@/components/ui';

interface CreditLotView {
  referenceMonth: string;
  expiresAt: string;
  originalMinutes: number;
  remainingMinutes: number;
}

interface PairView {
  entryMinute: number;
  exitMinute: number;
  durationMinutes: number;
}

interface TimesheetDayView {
  shiftDate: string;
  status: string;
  workedClockMinutes: number;
  expectedMinutes: number;
  nightClockMinutes: number;
  nightReductionMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  excusedMinutes?: number;
  flags: string[];
  pairs?: PairView[];
  unpairedPunchIds?: string[];
}

interface TimesheetView {
  id: string;
  referenceMonth: string;
  periodStart: string;
  periodEnd: string;
  status: 'CLOSED' | 'SIGNED';
  timeBankPolicyApplied: 'NONE' | 'BANK_6M' | 'BANK_12M';
  timesheetHash: string;
  closedAt: string;
  signedAt: string | null;
  signatureHash: string | null;
  totals: Record<string, number | string>;
  snapshot: {
    companyLegalName?: string;
    companyCnpj?: string;
    branchName?: string;
    branchTimezone?: string;
    employeeFullName?: string;
    employeeCpf?: string;
    scheduleName?: string;
    schedule?: { entryTime?: string | null; exitTime?: string | null; config?: { workDays?: number[] } };
    days?: TimesheetDayView[];
  };
}

interface EspelhoClientProps {
  bankBalanceMinutes: number;
  openLots: CreditLotView[];
  timesheets: TimesheetView[];
}

// Alertas que só informam; não deixam o dia "pendente".
const INFO_FLAGS = new Set(['HAS_ADJUSTMENTS', 'WORK_ON_REST_DAY']);

type DayKind = 'OK' | 'PENDING' | 'DAY_OFF' | 'VACATION' | 'EXCUSED' | 'NOT_EMPLOYED';

const DAY_KIND: Record<DayKind, { label: string; tone: PillTone }> = {
  OK: { label: 'Conforme', tone: 'green' },
  PENDING: { label: 'Pendente', tone: 'amber' },
  DAY_OFF: { label: 'Folga', tone: 'slate' },
  VACATION: { label: 'Férias', tone: 'blue' },
  EXCUSED: { label: 'Abonado', tone: 'blue' },
  NOT_EMPLOYED: { label: 'Fora do contrato', tone: 'slate' },
};

function dayKindOf(d: TimesheetDayView): DayKind {
  if (d.status === 'INCOMPLETE_PUNCHES' || d.status === 'ABSENT') return 'PENDING';
  if (d.flags.some((f) => !INFO_FLAGS.has(f))) return 'PENDING';
  if (d.status === 'DAY_OFF') return d.workedClockMinutes > 0 ? 'OK' : 'DAY_OFF';
  if (d.status === 'VACATION') return 'VACATION';
  if (d.status === 'EXCUSED') return 'EXCUSED';
  if (d.status === 'NOT_EMPLOYED') return 'NOT_EMPLOYED';
  return 'OK';
}

function monthLabel(referenceMonth: string): string {
  const [y, m] = referenceMonth.split('-');
  const name = MONTHS_LONG[Number(m) - 1] ?? referenceMonth;
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} de ${y}`;
}

function signedHours(minutes: number): string {
  return `${minutes > 0 ? '+' : ''}${formatMinutesAsHours(minutes)}`;
}

export function EspelhoClient({ bankBalanceMinutes, openLots, timesheets }: EspelhoClientProps) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string>(timesheets[0]?.id ?? '');
  const [filter, setFilter] = useState<'ALL' | 'PENDING'>('ALL');
  const [expandedDay, setExpandedDay] = useState<string | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  const [cpfConfirm, setCpfConfirm] = useState('');
  const [signing, setSigning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selected = timesheets.find((t) => t.id === selectedId) ?? timesheets[0] ?? null;
  const days = useMemo(() => selected?.snapshot.days ?? [], [selected]);
  const pendingCount = useMemo(() => days.filter((d) => dayKindOf(d) === 'PENDING').length, [days]);
  const visibleDays = filter === 'PENDING' ? days.filter((d) => dayKindOf(d) === 'PENDING') : days;
  const schedule = selected?.snapshot.schedule;
  const workDays = schedule?.config?.workDays;
  const tz = selected?.snapshot.branchTimezone ?? 'America/Sao_Paulo';

  async function handleSign(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setSigning(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch(`/api/timesheets/${selected.id}/sign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cpfConfirmation: cpfConfirm }),
      });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setErrorMsg(payload?.message ?? 'Não foi possível assinar o espelho.');
        return;
      }
      setCpfConfirm('');
      setSignOpen(false);
      router.refresh();
    } catch {
      setErrorMsg('Falha de rede. Tente novamente.');
    } finally {
      setSigning(false);
    }
  }

  function openSign() {
    setSignOpen(true);
    requestAnimationFrame(() =>
      document.getElementById('assinatura')?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
    );
  }

  const header = (
    <PageHeader
      icon={<IconFileText size={28} />}
      title="Espelho de ponto"
      subtitle="Confira suas marcações, horas e saldo de cada mês fechado."
      actions={
        selected ? (
          <>
            <label htmlFor="mes-espelho" className="sr-only">
              Mês do espelho
            </label>
            <div className="relative">
              <IconCalendar size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <select
                id="mes-espelho"
                value={selected.id}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  setErrorMsg(null);
                  setExpandedDay(null);
                  setSignOpen(false);
                }}
                className={`${inputClass} !w-auto !pl-10 font-semibold`}
              >
                {timesheets.map((ts) => (
                  <option key={ts.id} value={ts.id}>
                    {monthLabel(ts.referenceMonth)}
                  </option>
                ))}
              </select>
            </div>
            <a href={`/api/pdf/timesheet/${selected.id}`} className={buttonSecondary}>
              <IconDownload size={18} /> Baixar PDF
            </a>
            {selected.status === 'CLOSED' ? (
              <button type="button" onClick={openSign} className={buttonPrimary}>
                <IconPencil size={18} /> Assinar espelho
              </button>
            ) : null}
          </>
        ) : null
      }
    />
  );

  if (!selected) {
    return (
      <div className="space-y-6">
        {header}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <StatCard
            icon={<IconScale />}
            label="Banco de horas"
            value={signedHours(bankBalanceMinutes)}
            hint="Saldo atual"
            tone={bankBalanceMinutes >= 0 ? 'green' : 'rose'}
            valueTone={bankBalanceMinutes > 0 ? 'positive' : bankBalanceMinutes < 0 ? 'negative' : 'default'}
          />
        </div>
        <Card className="p-10 text-center">
          <p className="text-base font-semibold text-slate-900">Nenhum espelho fechado ainda</p>
          <p className="mt-1 text-sm text-slate-500">
            O espelho do mês aparece aqui depois que o RH fecha a competência.
          </p>
        </Card>
      </div>
    );
  }

  const totals = selected.totals;
  const worked = Number(totals.workedClockMinutes ?? 0);
  const expected = Number(totals.expectedMinutes ?? 0);
  const overtime = Number(totals.overtime50Minutes ?? 0) + Number(totals.overtime100Minutes ?? 0);
  const closingBank = Number(totals.closingBankBalanceMinutes ?? 0);

  return (
    <div className="space-y-6">
      <div className="no-print">{header}</div>

      {/* Situação da assinatura */}
      {selected.status === 'CLOSED' ? (
        <div className="no-print flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 text-amber-600">
              <IconAlert />
            </span>
            <div>
              <p className="font-semibold text-amber-900">Aguardando sua assinatura</p>
              <p className="text-sm text-amber-800">
                Confira as marcações de {monthLabel(selected.referenceMonth).toLowerCase()} e assine o espelho.
                {pendingCount > 0 ? ` Há ${pendingCount} dia(s) com pendência; fale com o RH antes de assinar se algo estiver errado.` : ''}
              </p>
            </div>
          </div>
          <button type="button" onClick={openSign} className={buttonPrimary}>
            Assinar agora
          </button>
        </div>
      ) : (
        <div className="no-print flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4">
          <span className="mt-0.5 text-emerald-600">
            <IconCheckCircle />
          </span>
          <div>
            <p className="font-semibold text-emerald-900">Espelho assinado</p>
            <p className="text-sm text-emerald-800">
              Assinado eletronicamente em{' '}
              {selected.signedAt ? formatDateTimeInTimeZone(selected.signedAt, tz) : '—'}. O documento não pode mais
              ser alterado.
            </p>
          </div>
        </div>
      )}

      <div className="no-print grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={<IconClock />} label="Horas trabalhadas" value={formatMinutesAsHours(worked)} hint="No mês" />
        <StatCard
          icon={<IconCalendar />}
          label="Horas previstas"
          value={formatMinutesAsHours(expected)}
          hint="Pela escala"
          tone="slate"
        />
        <StatCard
          icon={<IconZap />}
          label="Horas extras"
          value={formatMinutesAsHours(overtime)}
          hint={`50%: ${formatMinutesAsHours(Number(totals.overtime50Minutes ?? 0))} · 100%: ${formatMinutesAsHours(Number(totals.overtime100Minutes ?? 0))}`}
          tone="amber"
        />
        <StatCard
          icon={<IconScale />}
          label="Banco de horas"
          value={signedHours(bankBalanceMinutes)}
          hint={`Saldo atual · no fechamento: ${signedHours(closingBank)}`}
          tone={bankBalanceMinutes >= 0 ? 'green' : 'rose'}
          valueTone={bankBalanceMinutes > 0 ? 'positive' : bankBalanceMinutes < 0 ? 'negative' : 'default'}
        />
      </div>

      {openLots.length > 0 ? (
        <p className="no-print -mt-2 text-sm text-slate-500">
          Próximos vencimentos de crédito:{' '}
          {openLots
            .slice(0, 3)
            .map((lot) => `${signedHours(lot.remainingMinutes)} (${lot.referenceMonth}) vence em ${lot.expiresAt.split('-').reverse().join('/')}`)
            .join(' · ')}
        </p>
      ) : null}

      <Card className="print-only-card overflow-hidden" aria-labelledby="tabela-titulo">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 p-5 sm:px-6">
          <div>
            <h2 id="tabela-titulo" className="text-lg font-bold text-slate-900">
              {monthLabel(selected.referenceMonth)}
            </h2>
            <p className="text-sm text-slate-500">
              {selected.snapshot.employeeFullName} · CPF {formatCpf(selected.snapshot.employeeCpf ?? '')} ·{' '}
              {selected.snapshot.branchName} · {selected.snapshot.scheduleName}
            </p>
            <p className="hidden text-xs text-slate-500 print:block">
              {selected.snapshot.companyLegalName} · CNPJ {formatCnpj(selected.snapshot.companyCnpj ?? '')}
            </p>
          </div>
          <div className="no-print flex items-center gap-2">
            <div role="tablist" aria-label="Filtrar dias" className="inline-flex rounded-xl bg-slate-100 p-1">
              {(
                [
                  ['ALL', 'Todas as marcações'],
                  ['PENDING', `Pendências${pendingCount > 0 ? ` (${pendingCount})` : ''}`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  onClick={() => setFilter(key)}
                  className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                    filter === key ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              aria-label="Imprimir espelho"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <IconPrinter size={18} />
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-6 py-3">Data</th>
                <th scope="col" className="px-4 py-3">Jornada</th>
                <th scope="col" className="px-4 py-3">Marcações</th>
                <th scope="col" className="px-4 py-3 text-right">Trabalhadas</th>
                <th scope="col" className="px-4 py-3 text-right">Saldo</th>
                <th scope="col" className="px-6 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleDays.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center text-sm text-slate-500">
                    Nenhum dia com pendência neste mês.
                  </td>
                </tr>
              ) : null}
              {visibleDays.map((d) => {
                const kind = dayKindOf(d);
                const wd = weekdayOf(d.shiftDate);
                const isWorkDay = workDays ? workDays.includes(wd) : d.expectedMinutes > 0;
                const balance = d.overtimeMinutes - d.deficitMinutes;
                const pairs = d.pairs ?? [];
                const unpaired = d.unpairedPunchIds?.length ?? 0;
                const isOpen = expandedDay === d.shiftDate;
                const [, mm, dd] = d.shiftDate.split('-');
                return (
                  <tr key={d.shiftDate} className={`align-top ${isOpen ? 'bg-blue-50/40' : 'hover:bg-slate-50/60'}`}>
                    <td className="whitespace-nowrap px-6 py-3.5">
                      <button
                        type="button"
                        onClick={() => setExpandedDay(isOpen ? null : d.shiftDate)}
                        aria-expanded={isOpen}
                        className="text-left"
                      >
                        <span className="font-semibold text-slate-900">
                          {dd}/{mm}
                        </span>{' '}
                        <span className="text-slate-500">{WEEKDAYS_SHORT[wd]}</span>
                      </button>
                      {isOpen ? (
                        <div className="mt-2 max-w-[18rem] whitespace-normal text-xs text-slate-600">
                          Previsto {formatMinutesAsHours(d.expectedMinutes)} · noturno{' '}
                          {formatMinutesAsHours(d.nightClockMinutes)} (+{d.nightReductionMinutes} min)
                          {d.excusedMinutes ? ` · abonado ${formatMinutesAsHours(d.excusedMinutes)}` : ''}
                        </div>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-slate-600">
                      {isWorkDay && schedule?.entryTime && schedule?.exitTime
                        ? `${schedule.entryTime.slice(0, 5)} – ${schedule.exitTime.slice(0, 5)}`
                        : isWorkDay
                          ? formatMinutesAsHours(d.expectedMinutes)
                          : 'Descanso'}
                    </td>
                    <td className="px-4 py-3.5">
                      {pairs.length === 0 && unpaired === 0 ? (
                        <span className="text-slate-500">—</span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {pairs.flatMap((p, i) => [
                            <span key={`${i}-in`} className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-700">
                              {minuteToClock(p.entryMinute)}
                            </span>,
                            <span key={`${i}-out`} className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-700">
                              {minuteToClock(p.exitMinute)}
                            </span>,
                          ])}
                          {unpaired > 0 ? (
                            <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-800">
                              +{unpaired} sem par
                            </span>
                          ) : null}
                        </div>
                      )}
                      {d.flags.length > 0 ? (
                        <p className="mt-1.5 text-xs text-slate-500">
                          {d.flags.map((f) => FLAG_LABELS[f] ?? f).join(' · ')}
                        </p>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {d.workedClockMinutes > 0 ? formatMinutesAsHours(d.workedClockMinutes) : '—'}
                    </td>
                    <td
                      className={`whitespace-nowrap px-4 py-3.5 text-right font-mono font-semibold tabular-nums ${
                        balance > 0 ? 'text-emerald-600' : balance < 0 ? 'text-rose-600' : 'text-slate-500'
                      }`}
                    >
                      {balance === 0 ? '00h00' : signedHours(balance)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5">
                      <Pill tone={DAY_KIND[kind].tone}>{DAY_KIND[kind].label}</Pill>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {totals.standbyMinutes != null && Number(totals.standbyMinutes) > 0 ? (
          <p className="border-t border-slate-100 px-6 py-3 text-sm text-slate-600">
            Sobreaviso em espera {formatMinutesAsHours(Number(totals.standbyMinutes))} · equivalente a 1/3{' '}
            {formatMinutesAsHours(Number(totals.standbyEquivalentPayMinutes))} · acionamentos{' '}
            {formatMinutesAsHours(Number(totals.activatedWorkedMinutes))}
          </p>
        ) : null}

        <div className="no-print flex items-start gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-3 text-xs text-slate-500">
          <IconInfo size={16} className="mt-px shrink-0" />
          Este mês já foi fechado pelo RH. Para corrigir algo nele, fale com o RH; ajustes do mês atual são
          pedidos em Registrar ponto.
        </div>

        {/* Integridade e assinatura */}
        <div id="assinatura" className="scroll-mt-28 space-y-3 border-t border-slate-100 p-6 text-xs">
          <div>
            <span className="font-semibold text-slate-600">Hash do espelho (SHA-256)</span>
            <p className="mt-1 break-all rounded-xl bg-slate-50 p-3 font-mono text-slate-800">{selected.timesheetHash}</p>
          </div>

          {selected.status === 'SIGNED' && selected.signatureHash ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
              <p className="font-semibold">
                Assinado eletronicamente em{' '}
                {selected.signedAt ? formatDateTimeInTimeZone(selected.signedAt, tz) : ''}
              </p>
              <p className="mt-1 break-all font-mono text-[11px]">Hash da assinatura (SHA-256): {selected.signatureHash}</p>
            </div>
          ) : signOpen ? (
            <form onSubmit={handleSign} className="no-print rounded-2xl border border-blue-200 bg-blue-50/60 p-5">
              <p className="text-sm font-semibold text-slate-900">
                Assinar o espelho de {monthLabel(selected.referenceMonth).toLowerCase()}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                Confirme seu CPF para assinar eletronicamente. Depois de assinado, o documento não pode mais ser
                alterado.
              </p>
              {errorMsg ? (
                <p role="alert" className="mt-3 rounded-xl bg-rose-100 px-3 py-2 text-sm text-rose-800">
                  {errorMsg}
                </p>
              ) : null}
              <div className="mt-4 flex flex-wrap gap-2">
                <input
                  aria-label="CPF para assinatura eletrônica do espelho"
                  type="text"
                  inputMode="numeric"
                  required
                  autoFocus
                  placeholder="000.000.000-00"
                  value={cpfConfirm}
                  onChange={(e) => setCpfConfirm(e.target.value)}
                  className={`${inputClass} !w-56 font-mono`}
                />
                <button type="submit" disabled={signing} className={buttonPrimary}>
                  {signing ? 'Assinando...' : 'Confirmar assinatura'}
                </button>
                <button type="button" onClick={() => setSignOpen(false)} className={buttonSecondary}>
                  Cancelar
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
