'use client';

import Link from 'next/link';
import { Fragment, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api-fetch';
import { REQUEST_STATUS_LABELS, REQUEST_STATUS_TONES, formatShortDate, type RequestStatus } from '@/lib/request-labels';
import {
  IconAlert,
  IconCalendar,
  IconCheckCircle,
  IconCheckSquare,
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconFileText,
  IconList,
  IconPalm,
  IconPlus,
} from '@/components/icons';
import { AdjustmentRequestForm, type AbsenceCategory, type AdjustmentKind } from '@/components/adjustment-request-form';
import { Card, CardHeader, PageHeader, Pill, StatCard, buttonPrimary, inputClass } from '@/components/ui';

export interface RequestRow {
  id: string;
  source: 'ADJUSTMENT' | 'VACATION';
  kind: 'INCLUDE' | 'DISREGARD' | 'CERTIFICATE' | 'EXCUSE' | 'VACATION';
  referenceStart: string;
  referenceEnd: string | null;
  requestedAt: string;
  status: RequestStatus;
  reason: string | null;
  reviewNote: string | null;
  extra: string | null;
}

interface SolicitacoesClientProps {
  organizationId: string;
  employeeId: string;
  todayDate: string;
  timeZone: string;
  rows: RequestRow[];
}

const KIND_LABELS: Record<RequestRow['kind'], string> = {
  INCLUDE: 'Ajuste de ponto',
  DISREGARD: 'Desconsiderar marcação',
  CERTIFICATE: 'Atestado médico',
  EXCUSE: 'Abono',
  VACATION: 'Férias',
};

const KIND_ICONS: Record<RequestRow['kind'], React.ReactNode> = {
  INCLUDE: <IconCalendar size={18} />,
  DISREGARD: <IconCalendar size={18} />,
  CERTIFICATE: <IconPlus size={18} />,
  EXCUSE: <IconFileText size={18} />,
  VACATION: <IconPalm size={18} />,
};

type Tab = 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED';

interface Preset {
  type: AdjustmentKind;
  category?: AbsenceCategory;
  title: string;
}

export function SolicitacoesClient({ organizationId, employeeId, todayDate, timeZone, rows }: SolicitacoesClientProps) {
  const router = useRouter();
  const formRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>('ALL');
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'ALL' | 'ADJUSTMENT' | 'ABSENCE' | 'VACATION'>('ALL');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const count = (s: RequestStatus) => rows.filter((r) => r.status === s).length;
  const sentFmt = new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const visible = rows
    .filter((r) => (tab === 'ALL' ? true : r.status === tab))
    .filter((r) =>
      kindFilter === 'ALL'
        ? true
        : kindFilter === 'VACATION'
          ? r.kind === 'VACATION'
          : kindFilter === 'ABSENCE'
            ? r.kind === 'CERTIFICATE' || r.kind === 'EXCUSE'
            : r.kind === 'INCLUDE' || r.kind === 'DISREGARD',
    )
    .filter((r) => {
      const q = query.trim().toLowerCase();
      if (!q) return true;
      const text = [
        KIND_LABELS[r.kind],
        REQUEST_STATUS_LABELS[r.status],
        formatShortDate(r.referenceStart),
        r.referenceEnd ? formatShortDate(r.referenceEnd) : '',
        r.reason ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return text.includes(q);
    });

  function openForm(p: Preset) {
    setPreset(p);
    setFormKey((k) => k + 1);
    setMessage(null);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  async function handleCancel(row: RequestRow) {
    setBusy(true);
    setMessage(null);
    try {
      const url = row.source === 'VACATION' ? `/api/vacations/${row.id}/cancel` : `/api/adjustments/${row.id}/cancel`;
      const res = await apiFetch(url, { method: 'POST' });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        setMessage({ kind: 'err', text: payload?.message ?? 'Não foi possível cancelar.' });
        return;
      }
      setMessage({ kind: 'ok', text: 'Solicitação cancelada.' });
      router.refresh();
    } catch {
      setMessage({ kind: 'err', text: 'Falha de rede. Tente novamente.' });
    } finally {
      setBusy(false);
    }
  }

  const tabs: Array<[Tab, string]> = [
    ['ALL', 'Todas'],
    ['PENDING', 'Em análise'],
    ['APPROVED', 'Aprovadas'],
    ['REJECTED', 'Recusadas'],
  ];

  const quick: Array<{ preset?: Preset; href?: string; title: string; text: string; icon: React.ReactNode }> = [
    {
      preset: { type: 'INCLUDE_PUNCH', title: 'Solicitar ajuste' },
      title: 'Solicitar ajuste',
      text: 'Inclua uma marcação esquecida.',
      icon: <IconCalendar />,
    },
    {
      preset: { type: 'EXCUSED_ABSENCE', category: 'MEDICAL_CERTIFICATE', title: 'Informar atestado' },
      title: 'Informar atestado',
      text: 'Abono por atestado médico.',
      icon: <IconPlus />,
    },
    {
      preset: { type: 'EXCUSED_ABSENCE', category: 'COMPANY_EXCUSED', title: 'Solicitar abono' },
      title: 'Solicitar abono',
      text: 'Peça o abono de um período.',
      icon: <IconFileText />,
    },
    { href: '/ferias#planejar', title: 'Solicitar férias', text: 'Escolha as datas no calendário.', icon: <IconPalm /> },
  ];

  const renderDetail = (r: RequestRow) => (
    <div className="space-y-1.5 rounded-xl bg-white p-4 text-sm ring-1 ring-slate-200">
      {r.extra ? <p className="text-slate-700">{r.extra}</p> : null}
      {r.reason ? (
        <p className="text-slate-600">
          <span className="font-semibold text-slate-800">Justificativa:</span> {r.reason}
        </p>
      ) : null}
      {r.reviewNote ? (
        <p className="text-slate-600">
          <span className="font-semibold text-slate-800">Parecer do RH:</span> {r.reviewNote}
        </p>
      ) : null}
      {r.status === 'PENDING' ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCancel(r)}
          className="mt-1 text-xs font-semibold text-rose-700 hover:underline disabled:opacity-50"
        >
          Cancelar solicitação
        </button>
      ) : null}
    </div>
  );
  const emptyText = rows.length === 0 ? 'Você ainda não fez nenhuma solicitação.' : 'Nada encontrado com esses filtros.';

  return (
    <div className="space-y-4 lg:space-y-6">
      <PageHeader
        titleInAppBar
        icon={<IconCheckSquare size={28} />}
        title="Minhas solicitações"
        subtitle="Acompanhe seus pedidos em um só lugar."
        actions={
          <button
            type="button"
            onClick={() => openForm({ type: 'INCLUDE_PUNCH', title: 'Nova solicitação' })}
            className={`${buttonPrimary} max-lg:min-h-13 max-lg:w-full max-lg:text-base`}
          >
            <IconPlus size={18} /> Nova solicitação
          </button>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4 lg:space-y-6">
          <div className="grid grid-cols-4 gap-4 max-lg:hidden">
            <StatCard icon={<IconClock />} label="Em análise" value={count('PENDING')} tone="blue" />
            <StatCard icon={<IconCheckCircle />} label="Aprovadas" value={count('APPROVED')} tone="green" />
            <StatCard icon={<IconAlert />} label="Recusadas" value={count('REJECTED')} tone="rose" />
            <StatCard icon={<IconList />} label="Total" value={rows.length} tone="slate" />
          </div>

          {message ? (
            <div
              role={message.kind === 'err' ? 'alert' : 'status'}
              className={`rounded-xl border px-4 py-3 text-sm ${
                message.kind === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {message.text}
            </div>
          ) : null}

          {preset ? (
            <div ref={formRef} className="scroll-mt-28">
              <Card className="p-4 lg:p-6" aria-labelledby="form-titulo">
                <CardHeader icon={<IconPlus />} title={preset.title} titleId="form-titulo" />
                <div className="mt-4">
                  <AdjustmentRequestForm
                    key={formKey}
                    organizationId={organizationId}
                    employeeId={employeeId}
                    todayDate={todayDate}
                    timeZone={timeZone}
                    todayPunches={[]}
                    initialType={preset.type}
                    initialCategory={preset.category}
                    onSent={(text) => {
                      setPreset(null);
                      setMessage({ kind: 'ok', text });
                    }}
                    onCancel={() => setPreset(null)}
                  />
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  Para desconsiderar uma batida de hoje, use a seção de ajustes em{' '}
                  <Link href="/ponto" className="font-semibold text-blue-700 hover:underline">
                    Registrar ponto
                  </Link>
                  .
                </p>
              </Card>
            </div>
          ) : null}

          <div>
            <div role="tablist" aria-label="Filtrar por status" className="ui-tab-list ui-chips">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className="ui-tab"
                >
                  {label}
                </button>
              ))}
            </div>

            <div
              className={`mt-3 grid gap-3 lg:mt-4 lg:grid-cols-[minmax(0,1fr)_auto] ${rows.length === 0 ? 'max-lg:hidden' : ''}`}
            >
              <input
                type="search"
                aria-label="Buscar solicitação"
                placeholder="Tipo, data ou status…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={inputClass}
              />
              <select
                aria-label="Filtrar por tipo"
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}
                className={inputClass}
              >
                <option value="ALL">Todos os tipos</option>
                <option value="ADJUSTMENT">Ajustes de ponto</option>
                <option value="ABSENCE">Abonos e atestados</option>
                <option value="VACATION">Férias</option>
              </select>
            </div>
          </div>

          <ul aria-label="Lista de solicitações" className="space-y-3 lg:hidden">
            {visible.length === 0 ? (
              <li className="ui-surface px-4 py-8 text-center text-sm text-slate-600">{emptyText}</li>
            ) : null}
            {visible.map((r) => {
              const key = `${r.source}-${r.id}`;
              const isOpen = expanded === key;
              return (
                <li key={key} className="ui-surface p-4">
                  <div className="flex items-start gap-3">
                    <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-blue-50 text-slate-700">
                      {KIND_ICONS[r.kind]}
                    </span>
                    <div className="min-w-0 flex-1 wrap-break-word">
                      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                        <p className="font-bold text-slate-900">{KIND_LABELS[r.kind]}</p>
                        <Pill tone={REQUEST_STATUS_TONES[r.status]}>{REQUEST_STATUS_LABELS[r.status]}</Pill>
                      </div>
                      <p className="text-sm text-slate-600">
                        {formatShortDate(r.referenceStart)}
                        {r.referenceEnd ? ` a ${formatShortDate(r.referenceEnd)}` : ''}
                      </p>
                      {r.reason && !isOpen ? <p className="mt-0.5 line-clamp-2 text-sm text-slate-700">{r.reason}</p> : null}
                    </div>
                  </div>
                  {isOpen ? (
                    <div className="mt-3">
                      <p className="mb-2 text-xs text-slate-600">
                        Enviada em {sentFmt.format(new Date(r.requestedAt)).replace(',', ' às')}
                      </p>
                      {renderDetail(r)}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setExpanded(isOpen ? null : key)}
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Ocultar' : 'Ver'} detalhes: ${KIND_LABELS[r.kind]}, ${formatShortDate(r.referenceStart)}`}
                    className="-mb-2 ml-auto flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-700"
                  >
                    {isOpen ? 'Ocultar detalhes' : 'Ver detalhes'}
                    <IconChevronRight size={18} className={`transition ${isOpen ? '-rotate-90' : ''}`} />
                  </button>
                </li>
              );
            })}
          </ul>

          <Card className="hidden overflow-hidden lg:block">
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Lista de solicitações">
              <table className="w-full min-w-[680px] text-left text-sm">
                <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="px-6 py-3">Tipo</th>
                    <th scope="col" className="px-4 py-3">Data de referência</th>
                    <th scope="col" className="px-4 py-3">Enviado em</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-6 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visible.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-6 py-10 text-center text-slate-500">
                        {emptyText}
                      </td>
                    </tr>
                  ) : null}
                  {visible.map((r) => {
                    const key = `${r.source}-${r.id}`;
                    const isOpen = expanded === key;
                    return (
                      <Fragment key={key}>
                        <tr className={isOpen ? 'bg-blue-50/40' : 'hover:bg-slate-50/60'}>
                          <td className="px-6 py-3.5">
                            <span className="flex items-center gap-3">
                              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                                {KIND_ICONS[r.kind]}
                              </span>
                              <span className="font-semibold text-slate-900">{KIND_LABELS[r.kind]}</span>
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">
                            {formatShortDate(r.referenceStart)}
                            {r.referenceEnd ? ` a ${formatShortDate(r.referenceEnd)}` : ''}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-slate-700">
                            {sentFmt.format(new Date(r.requestedAt)).replace(',', ' às')}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <Pill tone={REQUEST_STATUS_TONES[r.status]}>{REQUEST_STATUS_LABELS[r.status]}</Pill>
                          </td>
                          <td className="whitespace-nowrap px-6 py-3.5 text-right">
                            <button
                              type="button"
                              onClick={() => setExpanded(isOpen ? null : key)}
                              aria-expanded={isOpen}
                              className="inline-flex items-center gap-1 rounded-lg border border-blue-300 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                            >
                              Ver detalhes
                              <IconChevronDown size={14} className={`transition ${isOpen ? 'rotate-180' : ''}`} />
                            </button>
                          </td>
                        </tr>
                        {isOpen ? (
                          <tr className="bg-blue-50/40">
                            <td colSpan={5} className="px-6 pb-4 pt-1">
                              {renderDetail(r)}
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

        <Card className="h-fit p-4 lg:p-6" aria-labelledby="rapido-titulo">
          <h2 id="rapido-titulo" className="text-lg font-bold text-slate-900">
            Acesso rápido
          </h2>
          <p className="mt-1 text-sm text-slate-500">Faça uma nova solicitação de forma rápida e prática.</p>
          <ul className="mt-4 space-y-3">
            {quick.map((q) => {
              const inner = (
                <>
                  <span className="text-blue-600">{q.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-900">{q.title}</span>
                    <span className="block text-xs text-slate-500">{q.text}</span>
                  </span>
                  <IconChevronRight size={18} className="text-slate-400" />
                </>
              );
              const cls =
                'flex w-full items-center gap-3 rounded-xl border border-slate-200 p-4 text-left transition hover:border-blue-300 hover:bg-blue-50/40';
              return (
                <li key={q.title}>
                  {q.href ? (
                    <Link href={q.href} className={cls}>
                      {inner}
                    </Link>
                  ) : (
                    <button type="button" onClick={() => q.preset && openForm(q.preset)} className={cls}>
                      {inner}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
    </div>
  );
}
