'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api-fetch';
import {
  MONTHS_LONG,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_TONES,
  formatShortDate,
  weekdayOf,
} from '@/lib/request-labels';
import {
  IconArrowRight,
  IconCalendar,
  IconCheck,
  IconCheckCircle,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconFileText,
  IconInfo,
  IconPalm,
  IconPlus,
  IconTimer,
} from '@/components/icons';
import { Card, IconTile, StatCard, buttonPrimary, buttonSecondary, inputClass, Pill } from '@/components/ui';

interface CycleView {
  acquisitionStart: string;
  acquisitionEnd: string;
  concessionLimit: string;
}

interface VacationView {
  id: string;
  acquisitionStart: string;
  acquisitionEnd: string;
  entitledDays: number;
  startDate: string;
  endDate: string;
  daysCount: number;
  abonoPecuniarioDays: number;
  abonoRequiresEmployerConsent: boolean;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
  requestedAt?: string;
}

interface OnCallView {
  id: string;
  branchTimezone: string;
  startsAt: string;
  endsAt: string;
  note: string | null;
  status: 'SCHEDULED' | 'CANCELLED';
}

interface FeriasClientProps {
  organizationId: string;
  employeeId: string;
  todayDate: string;
  cycles: CycleView[];
  vacations: VacationView[];
  onCallShifts: OnCallView[];
}

// ----- Datas civis "AAAA-MM-DD" (sem fuso) -----
function isoOf(y: number, m0: number, d: number): string {
  return new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
}
function daysBetweenInclusive(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
}

const WEEK_HEADER = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WEEKDAY_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

export function FeriasClient({
  organizationId,
  employeeId,
  todayDate,
  cycles,
  vacations,
  onCallShifts,
}: FeriasClientProps) {
  const router = useRouter();

  // Uso por período aquisitivo: dias de gozo + dias vendidos de pedidos aprovados ou em análise.
  const cycleStats = useMemo(
    () =>
      cycles.map((c) => {
        const related = vacations.filter(
          (v) => v.acquisitionStart === c.acquisitionStart && (v.status === 'APPROVED' || v.status === 'PENDING'),
        );
        const entitled = related.reduce((max, v) => Math.max(max, v.entitledDays), 0) || 30;
        const used = related.reduce((acc, v) => acc + v.daysCount + v.abonoPecuniarioDays, 0);
        return { cycle: c, entitled, used, remaining: Math.max(0, entitled - used), complete: c.acquisitionEnd < todayDate };
      }),
    [cycles, vacations, todayDate],
  );

  // Período em foco: o mais antigo já completo com saldo; senão, o período em andamento.
  const focusIndex = (() => {
    const idx = cycleStats.findIndex((s) => s.complete && s.remaining > 0);
    return idx >= 0 ? idx : Math.max(0, cycleStats.length - 1);
  })();
  const focus = cycleStats[focusIndex] ?? null;

  const [cycleIndex, setCycleIndex] = useState(focusIndex);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [entitledDays, setEntitledDays] = useState<12 | 18 | 24 | 30>(30);
  const [abonoDays, setAbonoDays] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [viewMonth, setViewMonth] = useState(() => {
    const [y, m] = todayDate.split('-').map(Number);
    return { y: y!, m0: m! - 1 };
  });
  const dialogRef = useRef<HTMLDivElement>(null);

  const selectedCycle = cycles[cycleIndex] ?? cycles[0];
  const maxAbono = Math.floor(entitledDays / 3);
  const selectedDays = startDate && endDate && endDate >= startDate ? daysBetweenInclusive(startDate, endDate) : 0;
  const pendingCount = vacations.filter((v) => v.status === 'PENDING').length;

  const bookedRanges = vacations.filter((v) => v.status === 'APPROVED' || v.status === 'PENDING');
  const bookedOn = (iso: string) => bookedRanges.find((v) => iso >= v.startDate && iso <= v.endDate) ?? null;

  useEffect(() => {
    if (!dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDialogOpen(false);
    };
    document.addEventListener('keydown', onKey);
    dialogRef.current?.querySelector<HTMLElement>('input, select, button')?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [dialogOpen]);

  function pickDay(iso: string) {
    setFeedback(null);
    if (!startDate || endDate) {
      setStartDate(iso);
      setEndDate('');
      return;
    }
    if (iso < startDate) {
      setStartDate(iso);
      return;
    }
    setEndDate(iso);
  }

  function openDialog() {
    setFormError(null);
    setFeedback(null);
    setDialogOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedCycle) return;
    if (!startDate || !endDate) {
      setFormError('Escolha a data de início e a de fim das férias.');
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const res = await apiFetch('/api/vacations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
          employeeId,
          acquisitionStart: selectedCycle.acquisitionStart,
          acquisitionEnd: selectedCycle.acquisitionEnd,
          startDate,
          endDate,
          entitledDays,
          abonoPecuniarioDays: abonoDays,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        vacation?: { abono_requires_employer_consent?: boolean };
        message?: string;
      } | null;

      if (!res.ok) {
        setFormError(payload?.message ?? 'Solicitação recusada pelas regras da CLT.');
        return;
      }

      setStartDate('');
      setEndDate('');
      setAbonoDays(0);
      setDialogOpen(false);
      setFeedback({
        kind: 'ok',
        text: payload?.vacation?.abono_requires_employer_consent
          ? 'Férias solicitadas! A venda de dias pedida fora do prazo de 15 dias (art. 143 §1º) depende do aceite da empresa.'
          : 'Solicitação de férias enviada para aprovação.',
      });
      router.refresh();
    } catch {
      setFormError('Falha de rede. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel(id: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/vacations/${id}/cancel`, { method: 'POST' });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        setFeedback({ kind: 'err', text: payload?.message ?? 'Não foi possível cancelar.' });
        return;
      }
      router.refresh();
    } catch {
      setFeedback({ kind: 'err', text: 'Falha de rede. Tente novamente.' });
    } finally {
      setBusy(false);
    }
  }

  // ----- Grade do mês (semanas completas, com dias dos meses vizinhos esmaecidos) -----
  const firstIso = isoOf(viewMonth.y, viewMonth.m0, 1);
  const firstWeekday = weekdayOf(firstIso);
  const daysInMonth = new Date(Date.UTC(viewMonth.y, viewMonth.m0 + 1, 0)).getUTCDate();
  const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: totalCells }, (_, i) => isoOf(viewMonth.y, viewMonth.m0, i - firstWeekday + 1));
  const weeks = Array.from({ length: totalCells / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  const monthTitle = `${MONTHS_LONG[viewMonth.m0]!.charAt(0).toUpperCase()}${MONTHS_LONG[viewMonth.m0]!.slice(1)} de ${viewMonth.y}`;
  const shiftMonth = (delta: number) =>
    setViewMonth(({ y, m0 }) => {
      const d = new Date(Date.UTC(y, m0 + delta, 1));
      return { y: d.getUTCFullYear(), m0: d.getUTCMonth() };
    });

  const visibleVacations = vacations.filter((v) => v.status !== 'CANCELLED');
  const upcomingShifts = onCallShifts
    .filter((s) => s.status === 'SCHEDULED' && s.endsAt.slice(0, 10) >= todayDate)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .slice(0, 4);

  const shiftWhen = (s: OnCallView) => {
    const tz = s.branchTimezone;
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      new Date(s.startsAt),
    );
    const time = (iso: string) =>
      new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(
        new Date(iso),
      );
    return { date, hours: `${time(s.startsAt)} às ${time(s.endsAt)}` };
  };

  const statusPill = (v: VacationView) => (
    <Pill
      tone={REQUEST_STATUS_TONES[v.status]}
      icon={
        v.status === 'PENDING' ? (
          <IconClock size={14} />
        ) : v.status === 'APPROVED' ? (
          <IconCheck size={14} />
        ) : undefined
      }
    >
      {REQUEST_STATUS_LABELS[v.status]}
    </Pill>
  );

  return (
    <div className="space-y-4 lg:space-y-6">
      {/* Cabeçalho */}
      <div className="hidden flex-wrap items-center justify-between gap-4 lg:flex">
        <div className="flex items-center gap-4">
          <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-100 text-blue-600">
            <IconCalendar size={28} />
          </span>
          <div>
            <h1 className="ui-page-title">Minhas férias</h1>
            <p className="ui-page-description">Planeje e acompanhe seus períodos.</p>
          </div>
        </div>
        <button type="button" onClick={openDialog} className={`${buttonPrimary} !px-6 !py-3 !text-base`}>
          <IconPlus size={20} /> Solicitar férias
        </button>
      </div>

      {feedback ? (
        <div
          role={feedback.kind === 'err' ? 'alert' : 'status'}
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Resumo e pedido (celular) */}
      <Card as="div" className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4 lg:hidden">
        <div className="flex flex-1 items-center gap-3">
          <IconTile size="lg">
            <IconPalm size={28} />
          </IconTile>
          <div>
            <p className="text-sm text-slate-600">Saldo de férias</p>
            <p className="whitespace-nowrap text-2xl font-extrabold text-blue-800">
              {focus ? `${focus.remaining} dias` : '—'}
            </p>
          </div>
        </div>
        {focus ? (
          <div className="border-slate-200 text-sm text-slate-900 min-[22.5rem]:border-l min-[22.5rem]:pl-4">
            <p className="text-xs text-slate-600">Período aquisitivo</p>
            <p>{formatShortDate(focus.cycle.acquisitionStart)} a</p>
            <p>{formatShortDate(focus.cycle.acquisitionEnd)}</p>
          </div>
        ) : null}
        {focus ? (
          <p className="w-full text-xs text-slate-600">
            {focus.complete
              ? `Gozar até ${formatShortDate(focus.cycle.concessionLimit)}`
              : `Em aquisição até ${formatShortDate(focus.cycle.acquisitionEnd)}`}
            {pendingCount > 0 ? ` · ${pendingCount} pedido(s) em análise` : ''}
          </p>
        ) : null}
      </Card>
      <button type="button" onClick={openDialog} className={`${buttonPrimary} min-h-13 w-full !text-base lg:hidden`}>
        <IconCalendar size={22} /> Solicitar férias
      </button>

      <div className="hidden grid-cols-3 gap-4 lg:grid">
        <StatCard
          icon={<IconPalm />}
          label="Saldo disponível"
          value={focus ? `${focus.remaining} dias` : '—'}
          hint={
            focus
              ? focus.complete
                ? `Gozar até ${formatShortDate(focus.cycle.concessionLimit)}`
                : `Em aquisição até ${formatShortDate(focus.cycle.acquisitionEnd)}`
              : undefined
          }
        />
        <StatCard
          icon={<IconCalendar />}
          label="Período aquisitivo"
          value={
            focus ? (
              <span className="text-xl">
                {formatShortDate(focus.cycle.acquisitionStart)} a {formatShortDate(focus.cycle.acquisitionEnd)}
              </span>
            ) : (
              '—'
            )
          }
        />
        <StatCard icon={<IconFileText />} label="Solicitações em andamento" value={pendingCount} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {/* Calendário */}
        <Card id="planejar" className="h-fit scroll-mt-20 p-3 lg:p-6" aria-labelledby="planejar-titulo">
          <div className="flex items-start gap-3 max-lg:sr-only">
            <IconCalendar className="mt-0.5 text-slate-800" />
            <div>
              <h2 id="planejar-titulo" className="text-lg font-bold text-slate-900">
                Planeje suas férias
              </h2>
              <p className="mt-0.5 text-sm text-slate-500">
                Visualize o calendário, escolha o período desejado e solicite.
              </p>
            </div>
          </div>

          <div className="lg:mt-5 lg:rounded-2xl lg:border lg:border-slate-200 lg:p-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => shiftMonth(-1)}
                aria-label="Mês anterior"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100"
              >
                <IconChevronLeft size={20} />
              </button>
              <p className="text-lg font-bold text-slate-900" aria-live="polite">
                {monthTitle}
              </p>
              <button
                type="button"
                onClick={() => shiftMonth(1)}
                aria-label="Próximo mês"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100"
              >
                <IconChevronRight size={20} />
              </button>
            </div>

            <table className="mt-4 w-full table-fixed border-separate border-spacing-y-1.5 text-center">
              <caption className="sr-only">{monthTitle}: toque no primeiro e no último dia das férias</caption>
              <thead>
                <tr>
                  {WEEK_HEADER.map((w) => (
                    <th key={w} scope="col" className="pb-2 text-sm font-medium text-slate-500">
                      {w}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weeks.map((week) => (
                  <tr key={week[0]}>
                    {week.map((iso, col) => {
                      const outside = iso.slice(5, 7) !== String(viewMonth.m0 + 1).padStart(2, '0');
                      const isStart = iso === startDate;
                      const isEnd = iso === endDate;
                      const edge = isStart || isEnd;
                      const inRange = Boolean(startDate && endDate && iso > startDate && iso < endDate);
                      const booked = bookedOn(iso);
                      const isPast = iso < todayDate;
                      const isToday = iso === todayDate;
                      const band = inRange || (isStart && endDate && !isEnd) || (isEnd && startDate !== endDate);
                      const roundL = col === 0 || isStart;
                      const roundR = col === 6 || isEnd;
                      return (
                        <td key={iso} className="p-0">
                          <div
                            className={`${band ? 'bg-blue-100' : ''} ${band && roundL ? 'rounded-l-lg' : ''} ${
                              band && roundR ? 'rounded-r-lg' : ''
                            }`}
                          >
                            <button
                              type="button"
                              disabled={isPast}
                              onClick={() => {
                                if (outside) {
                                  const [y, m] = iso.split('-').map(Number);
                                  setViewMonth({ y: y!, m0: m! - 1 });
                                }
                                pickDay(iso);
                              }}
                              aria-pressed={edge || inRange}
                              aria-label={`${Number(iso.slice(8))} — ${formatShortDate(iso)}${
                                booked ? ` (férias ${booked.status === 'APPROVED' ? 'aprovadas' : 'em análise'})` : ''
                              }`}
                              className={`mx-auto flex h-10 w-full max-w-[3rem] items-center justify-center rounded-lg text-sm font-medium transition ${
                                edge
                                  ? 'bg-blue-600 font-bold text-white shadow-sm'
                                  : inRange
                                    ? 'font-semibold text-slate-900'
                                    : booked
                                      ? booked.status === 'APPROVED'
                                        ? 'bg-sky-100 text-sky-800'
                                        : 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200'
                                      : outside || isPast
                                        ? 'text-slate-300'
                                        : 'text-slate-800 hover:bg-slate-100'
                              } ${isToday && !edge ? 'ring-2 ring-inset ring-blue-300' : ''} disabled:cursor-not-allowed`}
                            >
                              {Number(iso.slice(8))}
                            </button>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded bg-blue-600" /> Período selecionado
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded bg-sky-100 ring-1 ring-sky-200" /> Férias aprovadas
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3.5 w-3.5 rounded bg-emerald-50 ring-1 ring-emerald-200" /> Em análise
            </span>
          </div>

          {startDate ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-blue-50 px-4 py-3">
              <p className="text-sm text-slate-700">
                <span className="font-semibold text-slate-900">
                  {formatShortDate(startDate)}
                  {endDate ? ` a ${formatShortDate(endDate)}` : ''}
                </span>
                {selectedDays > 0 ? ` · ${selectedDays} dias` : ' · escolha o último dia'}
              </p>
              {endDate ? (
                <button type="button" onClick={openDialog} className={`${buttonPrimary} !py-2`}>
                  Solicitar estas datas
                </button>
              ) : null}
            </div>
          ) : null}
        </Card>

        <div className="min-w-0 space-y-4 lg:space-y-6">
          {/* Minhas solicitações */}
          <Card className="p-4 lg:p-6" aria-labelledby="pedidos-titulo">
            <div className="flex items-start gap-3">
              <IconFileText className="mt-0.5 text-slate-800" />
              <div>
                <h2 id="pedidos-titulo" className="text-lg font-bold text-slate-900">
                  Minhas solicitações
                </h2>
                <p className="mt-0.5 text-sm text-slate-500">Acompanhe o status das suas solicitações de férias.</p>
              </div>
            </div>
            {visibleVacations.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Nenhuma solicitação registrada.</p>
            ) : (
              <ul className="mt-4 divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
                {visibleVacations.map((v) => {
                  const isOpen = expanded === v.id;
                  return (
                    <li key={v.id}>
                      <button
                        type="button"
                        onClick={() => setExpanded(isOpen ? null : v.id)}
                        aria-expanded={isOpen}
                        className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-slate-50 lg:gap-4 lg:px-4"
                      >
                        <IconCalendar className="shrink-0 text-slate-600" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm text-slate-900">
                            <span className="font-semibold">
                              {formatShortDate(v.startDate)} a {formatShortDate(v.endDate)}
                            </span>{' '}
                            ({v.daysCount} dias)
                          </span>
                          <span className="block text-xs text-slate-500">
                            {v.requestedAt
                              ? `Solicitado em ${new Intl.DateTimeFormat('pt-BR').format(new Date(v.requestedAt))}`
                              : null}
                          </span>
                          <span className="mt-1.5 block lg:hidden">{statusPill(v)}</span>
                        </span>
                        <span className="max-lg:hidden">{statusPill(v)}</span>
                        <IconChevronRight
                          size={18}
                          className={`shrink-0 text-slate-500 transition ${isOpen ? 'rotate-90' : ''}`}
                        />
                      </button>
                      {isOpen ? (
                        <div className="space-y-1 bg-slate-50 px-4 py-3 text-sm lg:pl-14 text-slate-600">
                          <p>
                            Período aquisitivo {formatShortDate(v.acquisitionStart)} a {formatShortDate(v.acquisitionEnd)} ·
                            direito de {v.entitledDays} dias
                            {v.abonoPecuniarioDays > 0 ? ` · ${v.abonoPecuniarioDays} dias vendidos` : ''}
                          </p>
                          {v.abonoRequiresEmployerConsent ? (
                            <p className="text-amber-700">
                              Venda pedida fora do prazo (art. 143 §1º): depende do aceite da empresa.
                            </p>
                          ) : null}
                          {v.reviewNote ? <p>Parecer do RH: {v.reviewNote}</p> : null}
                          {v.status === 'PENDING' ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleCancel(v.id)}
                              className="text-xs font-semibold text-rose-700 hover:underline disabled:opacity-50"
                            >
                              Cancelar pedido
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          {/* Como solicitar */}
          <Card className="p-4 lg:p-6" aria-labelledby="como-titulo">
            <div className="flex items-start gap-3">
              <IconInfo className="mt-0.5 text-slate-800" />
              <div>
                <h2 id="como-titulo" className="text-lg font-bold text-slate-900">
                  Como solicitar
                </h2>
                <p className="mt-0.5 text-sm text-slate-500">É rápido e simples. Siga os passos:</p>
              </div>
            </div>
            <ol className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-3">
              {(
                [
                  ['Escolha o período', 'No calendário, selecione as datas de início e fim.', <IconCalendar key="i" />],
                  ['Solicite as férias', 'Clique em “Solicitar férias” e confirme o período.', <IconFileText key="i" />],
                  ['Acompanhe o status', 'Veja a análise e o resultado aqui em Minhas solicitações.', <IconCheckCircle key="i" />],
                ] as const
              ).map(([title, text, icon], i) => (
                <li key={title} className="relative">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-blue-100 text-sm font-bold text-blue-700">
                      {i + 1}
                    </span>
                    <span className="text-slate-700">{icon}</span>
                    {i < 2 ? (
                      <IconArrowRight size={18} className="ml-auto hidden text-slate-400 sm:block" />
                    ) : null}
                  </div>
                  <p className="mt-2 text-sm font-semibold text-slate-900">{title}</p>
                  <p className="text-sm text-slate-500">{text}</p>
                </li>
              ))}
            </ol>
          </Card>

          {/* Próximas escalas de sobreaviso */}
          <Card className="p-4 lg:p-6" aria-labelledby="sobreaviso-titulo">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <IconTimer className="mt-0.5 text-slate-800" />
                <div>
                  <h2 id="sobreaviso-titulo" className="text-lg font-bold text-slate-900">
                    Próximas escalas de sobreaviso
                  </h2>
                  <p className="mt-0.5 text-sm text-slate-500">Veja suas próximas escalas de sobreaviso.</p>
                </div>
              </div>
              <Link href="/sobreaviso" className="shrink-0 text-sm font-semibold text-blue-700 underline hover:text-blue-800">
                Ver sobreaviso
              </Link>
            </div>
            {upcomingShifts.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Nenhuma escala de sobreaviso agendada.</p>
            ) : (
              <ul className="mt-4 grid grid-cols-1 divide-y divide-slate-200 rounded-xl bg-slate-50 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                {upcomingShifts.slice(0, 2).map((s) => {
                  const w = shiftWhen(s);
                  return (
                    <li key={s.id} className="flex items-center gap-3 px-4 py-3">
                      <IconCalendar className="shrink-0 text-slate-600" />
                      <div>
                        <p className="text-sm text-slate-900">
                          <span className="font-semibold">{formatShortDate(w.date)}</span> (
                          {WEEKDAY_SHORT[weekdayOf(w.date)]})
                        </p>
                        <p className="text-sm text-slate-600">{w.hours}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {/* Confirmação do pedido */}
      {dialogOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Fechar"
            onClick={() => setDialogOpen(false)}
            className="fade-in absolute inset-0 bg-slate-950/40"
          />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="dialogo-titulo"
            className="pop-in relative max-h-full w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6"
          >
            <h2 id="dialogo-titulo" className="text-xl font-bold text-slate-900">
              Solicitar férias
            </h2>
            <p className="mt-1 text-sm text-slate-500">Confira o período e envie para a aprovação do RH.</p>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ferias-inicio" className="block text-sm font-medium text-slate-700">
                    Início
                  </label>
                  <input
                    id="ferias-inicio"
                    type="date"
                    required
                    min={todayDate}
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className={`mt-1.5 ${inputClass}`}
                  />
                </div>
                <div>
                  <label htmlFor="ferias-fim" className="block text-sm font-medium text-slate-700">
                    Fim
                  </label>
                  <input
                    id="ferias-fim"
                    type="date"
                    required
                    min={startDate || todayDate}
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className={`mt-1.5 ${inputClass}`}
                  />
                </div>
              </div>
              <p className="text-sm font-semibold text-blue-700">
                {selectedDays > 0 ? `${selectedDays} dias corridos` : 'Escolha as datas no calendário ou aqui.'}
              </p>

              <div>
                <label htmlFor="ferias-periodo-aquisitivo" className="block text-sm font-medium text-slate-700">
                  Período aquisitivo
                </label>
                <select
                  id="ferias-periodo-aquisitivo"
                  value={cycleIndex}
                  onChange={(e) => setCycleIndex(Number(e.target.value))}
                  className={`mt-1.5 ${inputClass}`}
                >
                  {cycleStats.map((s, idx) => (
                    <option key={s.cycle.acquisitionStart} value={idx}>
                      {formatShortDate(s.cycle.acquisitionStart)} a {formatShortDate(s.cycle.acquisitionEnd)} · saldo{' '}
                      {s.remaining} dias
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ferias-direito" className="block text-sm font-medium text-slate-700">
                    Direito (art. 130)
                  </label>
                  <select
                    id="ferias-direito"
                    value={entitledDays}
                    onChange={(e) => {
                      const next = Number(e.target.value) as 12 | 18 | 24 | 30;
                      setEntitledDays(next);
                      setAbonoDays((prev) => Math.min(prev, Math.floor(next / 3)));
                    }}
                    className={`mt-1.5 ${inputClass}`}
                  >
                    <option value={30}>30 dias</option>
                    <option value={24}>24 dias</option>
                    <option value={18}>18 dias</option>
                    <option value={12}>12 dias</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="ferias-abono-pecuniario" className="block text-sm font-medium text-slate-700">
                    Vender dias (até {maxAbono})
                  </label>
                  <input
                    id="ferias-abono-pecuniario"
                    type="number"
                    min={0}
                    max={maxAbono}
                    value={abonoDays}
                    onChange={(e) => setAbonoDays(Number(e.target.value))}
                    className={`mt-1.5 ${inputClass}`}
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Direito: 30 dias com até 5 faltas; 24 (6 a 14); 18 (15 a 23); 12 (24 a 32).
              </p>

              {formError ? (
                <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                  {formError}
                </p>
              ) : null}

              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setDialogOpen(false)} className={buttonSecondary}>
                  Cancelar
                </button>
                <button type="submit" disabled={busy} className={buttonPrimary}>
                  {busy ? 'Enviando...' : 'Confirmar solicitação'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
