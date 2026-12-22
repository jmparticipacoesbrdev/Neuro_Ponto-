'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { formatNsr } from '@/lib/formatters';
import { MONTHS_LONG, formatShortDate } from '@/lib/request-labels';
import {
  IconCalendar,
  IconCheckCircle,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconDownload,
  IconEye,
  IconFileText,
  IconInfo,
  IconReceipt,
} from '@/components/icons';
import { Card, Pill, buttonOutlineBlue, buttonPrimary, inputClass, type PillTone } from '@/components/ui';

interface DocumentosClientProps {
  timeZone: string;
  timesheets: Array<{ id: string; referenceMonth: string; periodStart: string; periodEnd: string; status: 'CLOSED' | 'SIGNED' }>;
  punches: Array<{ id: string; nsr: number; punchedAt: string }>;
  punchesTotal: number;
}

type Tab = 'ALL' | 'TIMESHEET' | 'RECEIPT';

interface DocRow {
  key: string;
  kind: 'TIMESHEET' | 'RECEIPT';
  name: string;
  period: string;
  month: string; // AAAA-MM, para o filtro de período
  sortKey: string;
  status: { label: string; tone: PillTone; icon: React.ReactNode };
  viewHref: string | null;
  downloadHref: string;
}

const PAGE_SIZE = 10;

function monthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  return `${MONTHS_LONG[Number(m) - 1] ?? ym}/${y}`;
}

export function DocumentosClient({ timeZone, timesheets, punches, punchesTotal }: DocumentosClientProps) {
  const [tab, setTab] = useState<Tab>('ALL');
  const [query, setQuery] = useState('');
  const [month, setMonth] = useState('ALL');
  const [page, setPage] = useState(1);

  const rows = useMemo<DocRow[]>(() => {
    const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
    const sheets: DocRow[] = timesheets.map((t) => ({
      key: `ts-${t.id}`,
      kind: 'TIMESHEET',
      name: `Folha de ponto — ${monthLabel(t.referenceMonth)}`,
      period: `${formatShortDate(t.periodStart)} a ${formatShortDate(t.periodEnd)}`,
      month: t.referenceMonth,
      sortKey: `${t.periodEnd}T23:59:59Z`,
      status:
        t.status === 'SIGNED'
          ? { label: 'Assinado', tone: 'green', icon: <IconCheckCircle size={14} /> }
          : { label: 'Aguardando assinatura', tone: 'amber', icon: <IconClock size={14} /> },
      viewHref: '/espelho',
      downloadHref: `/api/pdf/timesheet/${t.id}`,
    }));
    const receipts: DocRow[] = punches.map((p) => {
      const day = dayFmt.format(new Date(p.punchedAt));
      return {
        key: `pn-${p.id}`,
        kind: 'RECEIPT',
        name: `Comprovante de registro — ${formatShortDate(day)} ${timeFmt.format(new Date(p.punchedAt))}`,
        period: `NSR ${formatNsr(p.nsr)}`,
        month: day.slice(0, 7),
        sortKey: p.punchedAt,
        status: { label: 'Emitido', tone: 'blue', icon: <IconCheckCircle size={14} /> },
        viewHref: null,
        downloadHref: `/api/pdf/punch/${p.id}`,
      };
    });
    return [...sheets, ...receipts].sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  }, [timesheets, punches, timeZone]);

  const months = useMemo(() => Array.from(new Set(rows.map((r) => r.month))).sort().reverse(), [rows]);

  const filtered = rows
    .filter((r) => tab === 'ALL' || r.kind === tab)
    .filter((r) => month === 'ALL' || r.month === month)
    .filter((r) => {
      const q = query.trim().toLowerCase();
      return !q || `${r.name} ${r.period}`.toLowerCase().includes(q);
    });
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const change = (fn: () => void) => {
    fn();
    setPage(1);
  };

  const pageNumbers = (() => {
    const set = new Set([1, pages, current - 1, current, current + 1]);
    const list = [...set].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
    const out: Array<number | 'gap'> = [];
    list.forEach((n, i) => {
      if (i > 0 && n - list[i - 1]! > 1) out.push('gap');
      out.push(n);
    });
    return out;
  })();

  const summary: Array<{ tab: Tab; title: string; count: number; icon: React.ReactNode }> = [
    { tab: 'TIMESHEET', title: 'Folhas de ponto', count: timesheets.length, icon: <IconCalendar size={30} /> },
    { tab: 'RECEIPT', title: 'Comprovantes de registro', count: punchesTotal, icon: <IconReceipt size={30} /> },
  ];

  return (
    <div className="space-y-4 lg:space-y-6">
      <div className="hidden items-center gap-4 lg:flex">
        <span className="text-blue-600">
          <IconFileText size={44} />
        </span>
        <div>
          <h1 className="ui-page-title">Meus documentos</h1>
          <p className="ui-page-description">Acesse seus comprovantes e espelhos em um só lugar.</p>
        </div>
      </div>

      <div className="hidden grid-cols-2 gap-4 lg:grid">
        {summary.map((s) => (
          <button
            key={s.tab}
            type="button"
            onClick={() => change(() => setTab(s.tab))}
            className="flex items-center gap-5 ui-surface p-6 text-left transition hover:border-blue-300"
          >
            <span className="text-blue-600">{s.icon}</span>
            <span className="flex-1">
              <span className="block font-bold text-slate-900">{s.title}</span>
              <span className="block text-lg text-slate-600">
                <strong className="text-slate-900">{s.count}</strong> documento{s.count === 1 ? '' : 's'}
              </span>
            </span>
            <IconChevronRight className="text-slate-500" />
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
        <Card className="min-w-0 max-lg:border-0 max-lg:bg-transparent max-lg:shadow-none lg:p-6">
          <div role="tablist" aria-label="Tipo de documento" className="ui-tab-list ui-chips">
            {(
              [
                ['ALL', 'Todos'],
                ['TIMESHEET', 'Folhas de ponto'],
                ['RECEIPT', 'Comprovantes'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => change(() => setTab(key))}
                className="ui-tab"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mt-3 grid gap-3 lg:mt-5 lg:grid-cols-[minmax(0,1fr)_auto]">
            <input
              type="search"
              aria-label="Buscar por nome do documento"
              placeholder="Nome do documento…"
              value={query}
              onChange={(e) => change(() => setQuery(e.target.value))}
              className={inputClass}
            />
            <select
              aria-label="Período"
              value={month}
              onChange={(e) => change(() => setMonth(e.target.value))}
              className={inputClass}
            >
              <option value="ALL">Todos os períodos</option>
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </div>

          <ul aria-label="Lista de documentos" className="mt-4 space-y-3 lg:hidden">
            {shown.length === 0 ? (
              <li className="ui-surface px-4 py-8 text-center text-sm text-slate-600">Nenhum documento encontrado.</li>
            ) : null}
            {shown.map((r) => (
              <li key={r.key} className="ui-surface p-4">
                <div className="flex items-start gap-3">
                  <span className="shrink-0 text-blue-700">
                    {r.kind === 'TIMESHEET' ? <IconFileText size={24} /> : <IconReceipt size={24} />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-slate-900">{r.name}</p>
                    <p className="mt-0.5 text-sm text-slate-600">{r.period}</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Pill tone={r.status.tone} icon={r.status.icon}>
                    {r.status.label}
                  </Pill>
                  <span className="ml-auto flex gap-2">
                    {r.viewHref ? (
                      <Link href={r.viewHref} aria-label={`Ver ${r.name}`} className={`${buttonOutlineBlue} !px-3`}>
                        <IconEye size={18} /> Ver
                      </Link>
                    ) : null}
                    <a href={r.downloadHref} aria-label={`Baixar ${r.name}`} className={`${buttonPrimary} !px-3`}>
                      <IconDownload size={18} /> Baixar
                    </a>
                  </span>
                </div>
              </li>
            ))}
          </ul>

          <div
            className="mt-5 hidden overflow-x-auto lg:block"
            tabIndex={0}
            role="region"
            aria-label="Lista de documentos"
          >
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-slate-50/80 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="rounded-l-xl px-4 py-3">Nome do documento</th>
                  <th scope="col" className="px-4 py-3">Tipo</th>
                  <th scope="col" className="px-4 py-3">Período</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                  <th scope="col" className="rounded-r-xl px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shown.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                      Nenhum documento encontrado.
                    </td>
                  </tr>
                ) : null}
                {shown.map((r) => (
                  <tr key={r.key} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-3 font-semibold text-slate-900">
                        <span className="shrink-0 text-blue-600">
                          {r.kind === 'TIMESHEET' ? <IconFileText size={20} /> : <IconReceipt size={20} />}
                        </span>
                        {r.name}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <span className="rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700">
                        {r.kind === 'TIMESHEET' ? 'Folha de ponto' : 'Comprovante'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">{r.period}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <Pill tone={r.status.tone} icon={r.status.icon}>
                        {r.status.label}
                      </Pill>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex justify-end gap-2">
                        {r.viewHref ? (
                          <Link
                            href={r.viewHref}
                            className="inline-flex items-center rounded-lg border border-blue-300 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                          >
                            Ver
                          </Link>
                        ) : null}
                        <a
                          href={r.downloadHref}
                          aria-label={`Baixar ${r.name}`}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                        >
                          <IconDownload size={14} /> Baixar
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
            <p>
              {filtered.length === 0
                ? 'Nenhum documento'
                : `Exibindo ${(current - 1) * PAGE_SIZE + 1} a ${Math.min(current * PAGE_SIZE, filtered.length)} de ${filtered.length} documentos`}
              {punchesTotal > punches.length ? ` · comprovantes: os ${punches.length} mais recentes` : ''}
            </p>
            {pages > 1 ? (
              <nav aria-label="Paginação" className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={current === 1}
                  onClick={() => setPage(current - 1)}
                  aria-label="Página anterior"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
                >
                  <IconChevronLeft size={16} />
                </button>
                {pageNumbers.map((n, i) =>
                  n === 'gap' ? (
                    <span key={`g${i}`} className="px-1 text-slate-500">
                      …
                    </span>
                  ) : (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setPage(n)}
                      aria-current={n === current ? 'page' : undefined}
                      className={`inline-flex h-9 min-w-9 items-center justify-center rounded-lg px-2 font-semibold ${
                        n === current ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {n}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  disabled={current === pages}
                  onClick={() => setPage(current + 1)}
                  aria-label="Próxima página"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
                >
                  <IconChevronRight size={16} />
                </button>
              </nav>
            ) : null}
          </div>
        </Card>

        <Card className="h-fit p-4 lg:p-6">
          <span className="text-blue-600">
            <IconInfo size={30} />
          </span>
          <h2 className="mt-3 text-lg font-bold text-slate-900">Sobre seus documentos</h2>
          <ul className="mt-3 space-y-3 text-sm leading-relaxed text-slate-600">
            <li>
              <strong className="text-slate-800">Folha de ponto:</strong> gerada quando o RH fecha o mês. Confira e
              assine em{' '}
              <Link href="/espelho" className="font-semibold text-blue-700 hover:underline">
                Folha de ponto
              </Link>
              .
            </li>
            <li>
              <strong className="text-slate-800">Comprovante de registro:</strong> um para cada marcação, com o
              número sequencial (NSR), como prevê a Portaria 671/2021.
            </li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
