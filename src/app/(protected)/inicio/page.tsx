import Link from 'next/link';
import { getSelfEmployeeDashboard } from '@/infrastructure/repositories/punch-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfTimesheetsDashboard } from '@/infrastructure/repositories/timesheets-repository';
import { getSelfVacationsAndOnCall } from '@/infrastructure/repositories/vacations-oncall-repository';
import { formatMinutesAsHours } from '@/lib/formatters';
import { MONTHS_LONG } from '@/lib/request-labels';
import { buildUpcomingEvents } from '@/lib/self-events';
import {
  IconBriefcase,
  IconCalendar,
  IconCheck,
  IconCheckCircle,
  IconChevronRight,
  IconClock,
  IconFileText,
  IconPalm,
  IconPencil,
  IconScale,
  IconTimer,
} from '@/components/icons';
import { Card, IconTile, Pill, type PillTone } from '@/components/ui';
import { LiveClock } from './live-clock';

type PunchKind = 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT';

const STEP_LABELS: Record<PunchKind, string> = {
  IN: 'Entrada',
  BREAK_OUT: 'Saída para intervalo',
  BREAK_IN: 'Retorno do intervalo',
  OUT: 'Saída',
};

const STEP_DONE_LABELS: Record<PunchKind, string> = {
  IN: 'Entrada registrada',
  BREAK_OUT: 'Saída para intervalo registrada',
  BREAK_IN: 'Retorno do intervalo registrado',
  OUT: 'Saída registrada',
};

interface ListLink {
  key: string;
  href: string;
  icon: React.ReactNode;
  title: string;
  detail: string;
  pill: { label: string; tone: PillTone };
}

const summaryCardSize = 'min-h-32';

function ListCard({
  icon,
  title,
  id,
  items,
  empty,
  compact = false,
}: {
  icon: React.ReactNode;
  title: string;
  id: string;
  items: ListLink[];
  empty: string;
  compact?: boolean;
}) {
  return (
    <Card className={compact ? `${summaryCardSize} self-start p-5` : 'p-6'} aria-labelledby={id}>
      <h2 id={id} className="flex items-center gap-3 border-b border-slate-100 pb-4 text-lg font-bold text-slate-900">
        <span className="text-slate-700">{icon}</span>
        {title}
      </h2>
      {items.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">{empty}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {items.map((it) => (
            <li key={it.key}>
              <Link href={it.href} className="flex items-center gap-3 rounded-xl py-4 hover:bg-slate-50/70">
                <span className="shrink-0 text-slate-600">{it.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-slate-900">{it.title}</span>
                  <span className="block truncate text-xs text-slate-500">{it.detail}</span>
                </span>
                <Pill tone={it.pill.tone}>{it.pill.label}</Pill>
                <IconChevronRight size={18} className="shrink-0 text-slate-400" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default async function InicioPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) {
    return (
      <Card className="p-6 text-sm text-amber-900">Nenhuma organização ativa vinculada a este usuário.</Card>
    );
  }

  const dashboard = await getSelfEmployeeDashboard(activeOrg.organizationId, session.userId);
  const profile = dashboard.profile;
  if (!profile) {
    return (
      <Card className="p-6 text-sm text-slate-700">
        <h1 className="ui-page-title">Perfil de colaborador não vinculado</h1>
        <p className="ui-page-description">
          Seu usuário não tem cadastro de colaborador nesta organização, então não há jornada própria para mostrar.
        </p>
      </Card>
    );
  }

  const [sheets, vacOnCall] = await Promise.all([
    getSelfTimesheetsDashboard(activeOrg.organizationId, session.userId),
    getSelfVacationsAndOnCall(activeOrg.organizationId, session.userId),
  ]);

  const tz = profile.branchTimezone;
  const now = new Date();
  const nowMs = now.getTime();
  const today = dashboard.todayDate;
  const firstName = profile.fullName.trim().split(/\s+/)[0] ?? profile.fullName;
  const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
  const dateLabel = new Intl.DateTimeFormat('pt-BR', {
    timeZone: tz,
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(now);

  // Marcações de hoje em ordem e horas trabalhadas até agora.
  const ordered = [...dashboard.todayPunches].sort((a, b) => a.punched_at.localeCompare(b.punched_at));
  let workedMs = 0;
  for (let i = 0; i < ordered.length; i += 2) {
    const start = Date.parse(ordered[i]!.punched_at);
    const end = ordered[i + 1] ? Date.parse(ordered[i + 1]!.punched_at) : nowMs;
    if (end > start) workedMs += end - start;
  }
  const workedMin = Math.floor(workedMs / 60000);
  const schedule = profile.schedule;
  const entry = schedule.entryTime?.slice(0, 5) ?? null;
  const exit = schedule.exitTime?.slice(0, 5) ?? null;
  const steps: PunchKind[] = schedule.breakMinutes > 0 ? ['IN', 'BREAK_OUT', 'BREAK_IN', 'OUT'] : ['IN', 'OUT'];
  const expectedAt: Partial<Record<PunchKind, string>> = { ...(entry ? { IN: entry } : {}), ...(exit ? { OUT: exit } : {}) };
  const lastIdx = ordered.length - 1;
  const lastKind = lastIdx >= 0 ? (steps[lastIdx] ?? null) : null;

  const pendingAdjustments = dashboard.adjustments.filter((a) => a.status === 'PENDING');
  const pendingVacations = vacOnCall.vacations.filter((v) => v.status === 'PENDING');
  const pendingRequests = pendingAdjustments.length + pendingVacations.length;
  const unsigned = sheets.timesheets.filter((t) => t.status === 'CLOSED');

  const pendencias: ListLink[] = [
    ...unsigned.map((t) => {
      const [y, m] = t.referenceMonth.split('-');
      return {
        key: `ts-${t.id}`,
        href: '/espelho',
        icon: <IconFileText />,
        title: `Espelho de ponto — ${MONTHS_LONG[Number(m) - 1]}/${y}`,
        detail: 'Aguardando sua assinatura',
        pill: { label: 'Pendente', tone: 'amber' as const },
      };
    }),
    ...(pendingAdjustments.length > 0
      ? [
          {
            key: 'adj',
            href: '/solicitacoes',
            icon: <IconPencil />,
            title: 'Ajuste de ponto',
            detail:
              pendingAdjustments.length === 1
                ? 'Solicitação de ajuste em análise'
                : `${pendingAdjustments.length} solicitações de ajuste em análise`,
            pill: { label: 'Em análise', tone: 'blue' as const },
          },
        ]
      : []),
    ...(pendingVacations.length > 0
      ? [
          {
            key: 'vac',
            href: '/ferias',
            icon: <IconPalm />,
            title: 'Férias',
            detail:
              pendingVacations.length === 1
                ? 'Pedido de férias em análise'
                : `${pendingVacations.length} pedidos de férias em análise`,
            pill: { label: 'Em análise', tone: 'blue' as const },
          },
        ]
      : []),
  ];

  const eventos: ListLink[] = buildUpcomingEvents(vacOnCall, today, nowMs, 3).map((ev) => ({
    key: ev.id,
    href: ev.kind === 'VACATION' ? '/ferias' : '/sobreaviso',
    icon: ev.kind === 'VACATION' ? <IconPalm /> : <IconTimer />,
    title: ev.title,
    detail: ev.detail,
    pill: { label: 'Em breve', tone: 'blue' as const },
  }));

  const bank = sheets.bankBalanceMinutes;
  const stats = [
    {
      href: '/ponto',
      icon: <IconBriefcase />,
      label: 'Trabalhado hoje',
      value: formatMinutesAsHours(workedMin),
      className: 'text-slate-900',
    },
    {
      href: '/banco-horas',
      icon: <IconScale />,
      label: 'Banco de horas',
      value: `${bank > 0 ? '+' : ''}${formatMinutesAsHours(bank)}`,
      className: bank > 0 ? 'text-emerald-600' : bank < 0 ? 'text-rose-600' : 'text-slate-900',
    },
    {
      href: '/solicitacoes',
      icon: <IconFileText />,
      label: 'Solicitações em análise',
      value: String(pendingRequests),
      className: 'text-slate-900',
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="ui-page-title">Olá, {firstName}!</h1>
        <p className="ui-page-description">Aqui está o resumo da sua jornada.</p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="flex flex-col p-6 sm:p-8 lg:col-span-2" aria-labelledby="jornada-titulo">
          <div className="flex items-start gap-3">
            <IconCalendar size={28} className="text-blue-600" />
            <div>
              <h2 id="jornada-titulo" className="text-xl font-bold text-slate-900">
                Sua jornada hoje
              </h2>
              <p className="text-sm capitalize text-slate-500">{dateLabel}</p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-x-10 gap-y-6">
            <div className="flex items-center gap-4">
              <IconTile size="lg">
                <IconClock size={30} />
              </IconTile>
              <div>
                <LiveClock timeZone={tz} initial={timeFmt.format(now)} />
                <p className="text-sm text-slate-500">Horário atual</p>
              </div>
            </div>
            <div className="space-y-3 border-slate-200 sm:border-l sm:pl-10">
              <p className="flex items-center gap-2.5 text-slate-700">
                <IconCalendar size={20} className="text-blue-600" />
                Jornada:{' '}
                <strong className="text-slate-900">{entry && exit ? `${entry} às ${exit}` : 'horário flexível'}</strong>
              </p>
              <p className="flex items-center gap-2.5 text-slate-700">
                {lastKind ? (
                  <>
                    <IconCheckCircle size={20} className="text-emerald-600" />
                    {STEP_DONE_LABELS[lastKind]}:{' '}
                    <strong className="text-slate-900">{timeFmt.format(new Date(ordered[lastIdx]!.punched_at))}</strong>
                  </>
                ) : (
                  <>
                    <IconClock size={20} className="text-slate-400" />
                    Nenhuma marcação hoje
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="mt-auto pt-8">
            <Link
              href="/ponto"
              className="flex w-full items-center justify-center gap-3 rounded-xl bg-blue-600 px-6 py-4 text-base font-bold text-white shadow-lg shadow-blue-600/25 transition hover:bg-blue-700"
            >
              <IconClock size={22} /> Registrar ponto
            </Link>
          </div>
        </Card>

        <div className="grid grid-cols-1 gap-4">
          {stats.map((s) => (
            <Link
              key={s.href}
              href={s.href}
              className={`ui-surface ${summaryCardSize} flex items-center gap-4 p-5 transition-colors hover:border-blue-300`}
            >
              <IconTile>{s.icon}</IconTile>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-slate-600">{s.label}</span>
                <span className={`block text-2xl font-extrabold tracking-tight tabular-nums ${s.className}`}>
                  {s.value}
                </span>
              </span>
              <IconChevronRight className="shrink-0 text-slate-400" />
            </Link>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="p-6" aria-labelledby="marcacoes-titulo">
          <h2
            id="marcacoes-titulo"
            className="flex items-center gap-3 border-b border-slate-100 pb-4 text-lg font-bold text-slate-900"
          >
            <IconClock className="text-slate-700" /> Marcações de hoje
          </h2>
          <ol className="mt-3 space-y-1">
            {steps.map((kind, i) => {
              const punch = ordered[i];
              return (
                <li
                  key={kind}
                  className={`flex items-center gap-3 rounded-xl px-3 py-2.5 ${punch ? 'bg-emerald-50' : ''}`}
                >
                  {punch ? (
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white">
                      <IconCheck size={14} />
                    </span>
                  ) : (
                    <span className="h-6 w-6 rounded-full border-2 border-slate-300" aria-hidden="true" />
                  )}
                  <span className="flex-1">
                    <span className="block text-sm font-semibold text-slate-900">{STEP_LABELS[kind]}</span>
                    {!punch ? <span className="block text-xs text-slate-500">Pendente</span> : null}
                  </span>
                  <span className={`font-mono text-sm tabular-nums ${punch ? 'font-bold text-slate-900' : 'text-slate-500'}`}>
                    {punch ? timeFmt.format(new Date(punch.punched_at)) : (expectedAt[kind] ?? '—')}
                  </span>
                </li>
              );
            })}
          </ol>
          {ordered.length > steps.length ? (
            <p className="mt-2 text-xs text-slate-500">
              + {ordered.length - steps.length} marcação(ões) além do previsto.
            </p>
          ) : null}
        </Card>

        <ListCard
          id="pendencias-titulo"
          icon={<IconFileText />}
          title="Suas pendências"
          items={pendencias}
          empty="Nenhuma pendência. Tudo em dia!"
        />
        <ListCard
          id="eventos-titulo"
          icon={<IconCalendar />}
          title="Próximos eventos"
          items={eventos}
          empty="Nenhum evento agendado."
          compact
        />
      </div>
    </div>
  );
}
