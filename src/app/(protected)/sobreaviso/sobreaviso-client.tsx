'use client';

import { Fragment, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { formatMinutesAsHours } from '@/lib/formatters';
import { MONTHS_LONG, WEEKDAYS_SHORT, formatDayMonth, weekdayOf } from '@/lib/request-labels';
import {
  IconCalendar,
  IconCheck,
  IconChevronDown,
  IconClock,
  IconInfo,
  IconScale,
  IconTimer,
  IconZap,
} from '@/components/icons';
import { Card, CardHeader, PageHeader, Pill, StatCard, buttonPrimary, inputClass, type PillTone } from '@/components/ui';

interface ShiftView {
  id: string;
  startsAt: string;
  endsAt: string;
  note: string | null;
  status: 'SCHEDULED' | 'CANCELLED';
  standbyMinutes: number;
  activatedWorkedMinutes: number;
}

interface SobreavisoClientProps {
  timeZone: string;
  month: string;
  months: string[];
  shifts: ShiftView[];
  upcoming: ShiftView[];
  summary: {
    standbyMinutes: number;
    standbyEquivalentPayMinutes: number;
    activatedWorkedMinutes: number;
    activatedNightClockMinutes: number;
    interjornadaViolated: boolean;
    interjornadaDeficitMinutes: number;
  } | null;
  nowIso: string;
}

type ShiftState = 'CANCELLED' | 'RUNNING' | 'SCHEDULED' | 'ACTIVATED' | 'DONE';

const STATE: Record<ShiftState, { label: string; tone: PillTone }> = {
  CANCELLED: { label: 'Cancelada', tone: 'slate' },
  RUNNING: { label: 'Em andamento', tone: 'blue' },
  SCHEDULED: { label: 'Agendada', tone: 'green' },
  ACTIVATED: { label: 'Acionada', tone: 'blue' },
  DONE: { label: 'Concluída', tone: 'green' },
};

function stateOf(s: ShiftView, nowIso: string): ShiftState {
  if (s.status === 'CANCELLED') return 'CANCELLED';
  if (s.startsAt > nowIso) return 'SCHEDULED';
  if (s.endsAt > nowIso) return 'RUNNING';
  return s.activatedWorkedMinutes > 0 ? 'ACTIVATED' : 'DONE';
}

function monthTitle(ym: string): string {
  const [y, m] = ym.split('-');
  const name = MONTHS_LONG[Number(m) - 1] ?? ym;
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`;
}

export function SobreavisoClient({ timeZone, month, months, shifts, upcoming, summary, nowIso }: SobreavisoClientProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [nextOpen, setNextOpen] = useState(false);

  const dateFmt = new Intl.DateTimeFormat('pt-BR', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric' });
  const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
  const sameDay = (s: ShiftView) => dateFmt.format(new Date(s.startsAt)) === dateFmt.format(new Date(s.endsAt));
  const hours = (s: ShiftView) =>
    `${timeFmt.format(new Date(s.startsAt))} às ${timeFmt.format(new Date(s.endsAt))}${
      sameDay(s) ? '' : ` (${dateFmt.format(new Date(s.endsAt)).slice(0, 5)})`
    }`;
  const duration = (s: ShiftView) => Math.round((Date.parse(s.endsAt) - Date.parse(s.startsAt)) / 60000);

  const next = upcoming[0] ?? null;
  const history = [...shifts].sort((a, b) => b.startsAt.localeCompare(a.startsAt));

  // "sex, 24 jan 2025", no fuso da filial.
  const longDate = (iso: string) => {
    const [d, m, y] = dateFmt.format(new Date(iso)).split('/');
    const civil = `${y}-${m}-${d}`;
    const weekday = WEEKDAYS_SHORT[weekdayOf(civil)] ?? '';
    return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${formatDayMonth(civil)} ${y}`;
  };
  const renderDetail = (s: ShiftView) => {
    const st = stateOf(s, nowIso);
    const future = st === 'SCHEDULED';
    return (
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-white p-4 text-sm ring-1 ring-slate-200 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-slate-500">Duração da escala</dt>
          <dd className="font-semibold text-slate-900">{formatMinutesAsHours(duration(s))}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Espera paga (1/3)</dt>
          <dd className="font-semibold text-slate-900">
            {future || st === 'CANCELLED' ? '—' : formatMinutesAsHours(Math.round(s.standbyMinutes / 3))}
          </dd>
        </div>
        <div className="col-span-2">
          <dt className="text-xs text-slate-500">Observação</dt>
          <dd className="text-slate-700">{s.note || '—'}</dd>
        </div>
      </dl>
    );
  };

  return (
    <div className="space-y-4 lg:space-y-6">
      <PageHeader
        titleInAppBar
        icon={<IconTimer size={28} />}
        title="Meu sobreaviso"
        subtitle="Consulte suas escalas e acompanhe os acionamentos."
        actions={
          <div className="relative max-lg:w-full">
            <IconCalendar
              size={18}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
            />
            <select
              aria-label="Mês"
              value={month}
              onChange={(e) => router.push(`${pathname}?mes=${e.target.value}`)}
              className={`${inputClass} !pl-10 font-semibold lg:!w-auto`}
            >
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthTitle(m)}
                </option>
              ))}
            </select>
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4 lg:space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4">
            <StatCard
              icon={<IconClock />}
              label="Horas em espera"
              value={formatMinutesAsHours(summary?.standbyMinutes ?? 0)}
              hint={`Pagas como ${formatMinutesAsHours(summary?.standbyEquivalentPayMinutes ?? 0)} (1/3)`}
            />
            <StatCard
              icon={<IconZap />}
              label="Tempo acionado"
              value={formatMinutesAsHours(summary?.activatedWorkedMinutes ?? 0)}
              hint="Trabalho registrado na escala"
              tone="amber"
            />
            <StatCard
              icon={<IconCalendar />}
              label="Próximas escalas"
              className="max-lg:hidden"
              value={upcoming.length}
              hint={upcoming.length > 0 ? 'A partir de hoje' : 'Nenhuma agendada'}
              tone="green"
            />
          </div>

          <Card className="p-4 lg:p-6" aria-labelledby="proxima-titulo">
            <h2 id="proxima-titulo" className="text-lg font-bold text-slate-900">
              Próxima escala
            </h2>
            {next ? (
              <>
                <div className="mt-3 flex flex-wrap items-center gap-x-8 gap-y-4 max-lg:rounded-2xl max-lg:bg-blue-50 max-lg:p-4 lg:mt-4">
                  <div className="flex items-center gap-3">
                    <IconCalendar className="text-slate-600" />
                    <div>
                      <p className="text-xs text-slate-600">Data</p>
                      <p className="font-bold text-slate-900">{dateFmt.format(new Date(next.startsAt))}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <IconClock className="text-slate-600" />
                    <div>
                      <p className="text-xs text-slate-600">Horário</p>
                      <p className="font-bold text-slate-900">{hours(next)}</p>
                    </div>
                  </div>
                  <Pill tone={STATE[stateOf(next, nowIso)].tone} icon={<IconCalendar size={14} />}>
                    {STATE[stateOf(next, nowIso)].label}
                  </Pill>
                  <button
                    type="button"
                    onClick={() => setNextOpen((v) => !v)}
                    aria-expanded={nextOpen}
                    className={`${buttonPrimary} max-lg:w-full lg:ml-auto`}
                  >
                    {nextOpen ? 'Ocultar detalhes' : 'Ver detalhes'}
                  </button>
                </div>
                {nextOpen ? (
                  <dl className="mt-4 grid grid-cols-1 gap-3 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-xs text-slate-500">Duração</dt>
                      <dd className="font-semibold text-slate-900">{formatMinutesAsHours(duration(next))}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Espera paga (1/3)</dt>
                      <dd className="font-semibold text-slate-900">{formatMinutesAsHours(Math.round(duration(next) / 3))}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-slate-500">Observação</dt>
                      <dd className="text-slate-700">{next.note || '—'}</dd>
                    </div>
                  </dl>
                ) : null}
              </>
            ) : (
              <p className="mt-3 text-sm text-slate-500">Nenhuma escala agendada.</p>
            )}
          </Card>

          <Card className="overflow-hidden" aria-labelledby="historico-titulo">
            <h2 id="historico-titulo" className="p-4 lg:p-6 lg:pb-4 text-lg font-bold text-slate-900">
              Escalas de {monthTitle(month).toLowerCase()}
            </h2>
            <ul className="divide-y divide-slate-100 border-t border-slate-100 lg:hidden">
              {history.length === 0 ? (
                <li className="px-4 py-8 text-center text-sm text-slate-600">Nenhuma escala neste mês.</li>
              ) : null}
              {history.map((s) => {
                const st = stateOf(s, nowIso);
                const isOpen = expanded === s.id;
                return (
                  <li key={s.id} className={isOpen ? 'bg-blue-50/40' : ''}>
                    <button
                      type="button"
                      onClick={() => setExpanded(isOpen ? null : s.id)}
                      aria-expanded={isOpen}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left"
                    >
                      <IconCalendar className="shrink-0 text-slate-600" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold text-slate-900">{longDate(s.startsAt)}</span>
                        <span className="block text-sm text-slate-600">
                          Das {hours(s)} · {formatMinutesAsHours(duration(s))}
                        </span>
                      </span>
                      <Pill tone={STATE[st].tone}>{STATE[st].label}</Pill>
                      <IconChevronDown size={18} className={`shrink-0 text-slate-500 transition ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {isOpen ? <div className="px-4 pb-4">{renderDetail(s)}</div> : null}
                  </li>
                );
              })}
            </ul>
            <div
              className="hidden overflow-x-auto lg:block"
              tabIndex={0}
              role="region"
              aria-label="Histórico de sobreavisos"
            >
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="px-6 py-3">Data</th>
                    <th scope="col" className="px-4 py-3">Horário</th>
                    <th scope="col" className="px-4 py-3 text-right">Tempo em espera</th>
                    <th scope="col" className="px-4 py-3 text-right">Tempo acionado</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-6 py-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {history.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-10 text-center text-slate-500">
                        Nenhuma escala neste mês.
                      </td>
                    </tr>
                  ) : null}
                  {history.map((s) => {
                    const st = stateOf(s, nowIso);
                    const isOpen = expanded === s.id;
                    const future = st === 'SCHEDULED';
                    return (
                      <Fragment key={s.id}>
                        <tr className={isOpen ? 'bg-blue-50/40' : 'hover:bg-slate-50/60'}>
                          <td className="whitespace-nowrap px-6 py-3.5 font-medium text-slate-900">
                            {dateFmt.format(new Date(s.startsAt))}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">{hours(s)}</td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono tabular-nums text-slate-900">
                            {future || st === 'CANCELLED' ? '—' : formatMinutesAsHours(s.standbyMinutes)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-right font-mono tabular-nums text-slate-900">
                            {future || st === 'CANCELLED' ? '—' : formatMinutesAsHours(s.activatedWorkedMinutes)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <Pill
                              tone={STATE[st].tone}
                              icon={st === 'DONE' ? <IconCheck size={14} /> : st === 'ACTIVATED' ? <IconZap size={14} /> : undefined}
                            >
                              {STATE[st].label}
                            </Pill>
                          </td>
                          <td className="whitespace-nowrap px-6 py-3.5 text-right">
                            <button
                              type="button"
                              onClick={() => setExpanded(isOpen ? null : s.id)}
                              aria-expanded={isOpen}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Detalhes
                              <IconChevronDown size={14} className={`transition ${isOpen ? 'rotate-180' : ''}`} />
                            </button>
                          </td>
                        </tr>
                        {isOpen ? (
                          <tr className="bg-blue-50/40">
                            <td colSpan={6} className="px-6 pb-4 pt-1">
                              {renderDetail(s)}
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

        <div className="space-y-4 lg:space-y-6">
          <Card className="p-4 lg:p-6" aria-labelledby="como-funciona">
            <CardHeader icon={<IconInfo />} title="Como funciona" titleId="como-funciona" />
            <ul className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600">
              <li>
                Na escala de sobreaviso você fica à disposição fora do expediente. O tempo de espera é pago a{' '}
                <strong className="text-slate-800">1/3 da hora normal</strong> (CLT, art. 244 §2º).
              </li>
              <li>
                Se for chamado, registre o ponto ao começar e ao terminar: esse período conta como{' '}
                <strong className="text-slate-800">tempo acionado</strong>, pago como trabalho, e sai da espera.
              </li>
              <li>As escalas são definidas pelo RH.</li>
            </ul>
          </Card>

          {summary ? (
            <Card className="p-4 lg:p-6" aria-labelledby="descanso-titulo">
              <CardHeader icon={<IconScale />} title="Descanso entre jornadas" titleId="descanso-titulo" />
              <p
                className={`mt-3 text-sm font-semibold ${
                  summary.interjornadaViolated ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {summary.interjornadaViolated
                  ? `Abaixo de 11h neste mês (faltaram ${summary.interjornadaDeficitMinutes} min)`
                  : 'Conforme: 11h ou mais entre jornadas'}
              </p>
              <p className="mt-1 text-sm text-slate-500">
                Acionamentos noturnos (22h às 5h): {formatMinutesAsHours(summary.activatedNightClockMinutes)}
              </p>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
