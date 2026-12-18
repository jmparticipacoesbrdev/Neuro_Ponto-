'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  formatCpf,
  formatDateTimeInTimeZone,
  formatMinutesAsHours,
  formatNsr,
} from '@/lib/formatters';

interface DrilldownPunch {
  id: string;
  nsr: number;
  punchedAtUtc: string;
  source: string;
  verificationMethod: string;
  geofenceStatus: string;
  distanceMeters: number | null;
}

interface DrilldownAdjustment {
  id: string;
  adjustmentType: string;
  status: string;
  reason: string;
}

interface CalendarDayCell {
  date: string;
  status: string;
  expectedMinutes: number;
  workedClockMinutes: number;
  nightClockMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  breakTakenMinutes: number;
  flags: string[];
  isHoliday: boolean;
  hasOnCall: boolean;
  punches: DrilldownPunch[];
  adjustments: DrilldownAdjustment[];
}

interface CalendarEmployeeRow {
  employeeId: string;
  fullName: string;
  cpf: string;
  branchId: string;
  branchName: string;
  branchTimezone: string;
  scheduleName: string;
  totalWorkedMinutes: number;
  totalExpectedMinutes: number;
  cells: CalendarDayCell[];
}

interface CalendarData {
  weekStart: string;
  weekEnd: string;
  prevWeekStart: string;
  nextWeekStart: string;
  todayYmd: string;
  days: string[];
  columnTotals: Array<{
    date: string;
    totalExpectedMinutes: number;
    totalWorkedMinutes: number;
    alertsCount: number;
  }>;
  branches: Array<{ id: string; name: string }>;
  rows: CalendarEmployeeRow[];
}

const WEEKDAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function formatDayHeader(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  const dow = WEEKDAY_SHORT[dt.getUTCDay()] ?? '';
  return `${dow} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
}

function cellTone(cell: CalendarDayCell): string {
  if (cell.flags.length > 0 || cell.status === 'INCOMPLETE_PUNCHES') {
    return 'border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100';
  }
  if (cell.status === 'VACATION') {
    return 'border-purple-300 bg-purple-50 text-purple-900 hover:bg-purple-100';
  }
  if (cell.isHoliday) {
    return 'border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100';
  }
  if (cell.status === 'DAY_OFF') {
    return 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100';
  }
  if (cell.status === 'OK' && cell.workedClockMinutes > 0) {
    return 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100';
  }
  return 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50';
}

export function CalendarioClient({
  organizationName,
  data,
}: {
  organizationName: string;
  data: CalendarData;
}) {
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<{
    employee: CalendarEmployeeRow;
    cell: CalendarDayCell;
  } | null>(null);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const digits = query.replace(/\D/g, '');
    return data.rows.filter((row) => {
      if (branchFilter !== 'ALL' && row.branchId !== branchFilter) return false;
      if (q.length > 0) {
        const matchName = row.fullName.toLowerCase().includes(q);
        const matchCpf = digits.length > 0 && row.cpf.includes(digits);
        if (!matchName && !matchCpf) return false;
      }
      return true;
    });
  }, [data.rows, branchFilter, query]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-700">
            Calendário Visual · Previsto vs. Realizado
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Calendário Semanal — {organizationName}
          </h1>
          <p className="mt-0.5 text-xs text-slate-600">
            Semana de <strong>{data.weekStart}</strong> a <strong>{data.weekEnd}</strong>. Clique em
            qualquer dia para abrir o detalhamento cronológico de batidas.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href={`/painel/calendario?week=${data.prevWeekStart}`}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
          >
            ← Semana Anterior
          </Link>
          <Link
            href={`/painel/calendario?week=${data.todayYmd}`}
            className="rounded-lg bg-indigo-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800"
          >
            Hoje
          </Link>
          <Link
            href={`/painel/calendario?week=${data.nextWeekStart}`}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
          >
            Próxima Semana →
          </Link>
        </div>
      </div>

      {/* Filtros + Legenda */}
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="cal-busca" className="block text-xs font-medium text-slate-700">
              Colaborador
            </label>
            <input
              id="cal-busca"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Nome ou CPF..."
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="cal-filial" className="block text-xs font-medium text-slate-700">
              Filial
            </label>
            <select
              id="cal-filial"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
            >
              <option value="ALL">Todas as filiais</option>
              {data.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
          <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-emerald-900">
            Trabalhado
          </span>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-slate-700">
            Folga
          </span>
          <span className="rounded-full border border-purple-300 bg-purple-50 px-2.5 py-0.5 text-purple-900">
            Férias
          </span>
          <span className="rounded-full border border-sky-300 bg-sky-50 px-2.5 py-0.5 text-sky-900">
            Feriado
          </span>
          <span className="rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-rose-900">
            Alerta CLT
          </span>
        </div>
      </div>

      {/* Grade semanal */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-700">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold min-w-[180px]">
                  Colaborador
                </th>
                {data.columnTotals.map((col) => (
                  <th
                    key={col.date}
                    scope="col"
                    className={`px-2 py-3 text-center min-w-[110px] ${
                      col.date === data.todayYmd ? 'bg-indigo-50/70' : ''
                    }`}
                  >
                    <div className="font-bold text-slate-900">{formatDayHeader(col.date)}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-600">
                      {formatMinutesAsHours(col.totalWorkedMinutes)} /{' '}
                      {formatMinutesAsHours(col.totalExpectedMinutes)}
                    </div>
                  </th>
                ))}
                <th scope="col" className="px-3 py-3 text-right font-semibold min-w-[96px]">
                  Total Sem.
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-600">
                    Nenhum colaborador encontrado para os filtros aplicados.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr key={row.employeeId} className="hover:bg-slate-50/40">
                    <th scope="row" className="px-4 py-2.5 font-normal">
                      <div className="font-semibold text-slate-900">{row.fullName}</div>
                      <div className="text-[11px] text-slate-600">
                        {row.branchName} · {row.scheduleName}
                      </div>
                    </th>
                    {row.cells.map((cell) => (
                      <td key={cell.date} className="p-1.5">
                        <button
                          type="button"
                          onClick={() => setSelected({ employee: row, cell })}
                          title={`Ver detalhes de ${row.fullName} em ${cell.date}`}
                          className={`w-full rounded-lg border px-2 py-2 text-left transition ${cellTone(cell)}`}
                        >
                          <div className="font-mono font-bold">
                            {formatMinutesAsHours(cell.workedClockMinutes)}
                          </div>
                          <div className="text-[10px]">
                            Prev. {formatMinutesAsHours(cell.expectedMinutes)}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {cell.hasOnCall ? (
                              <span className="rounded bg-amber-200 px-1 text-[9px] font-bold text-amber-950">
                                Sobreaviso
                              </span>
                            ) : null}
                            {cell.flags.length > 0 ? (
                              <span className="rounded bg-rose-200 px-1 text-[9px] font-bold text-rose-950">
                                {cell.flags.length} alerta(s)
                              </span>
                            ) : null}
                          </div>
                        </button>
                      </td>
                    ))}
                    <td className="px-3 py-2.5 text-right font-mono">
                      <div className="font-bold text-slate-900">
                        {formatMinutesAsHours(row.totalWorkedMinutes)}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        / {formatMinutesAsHours(row.totalExpectedMinutes)}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Drawer de Drill-Down Diario */}
      {selected ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="drilldown-titulo"
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/40"
        >
          <div className="h-full w-full max-w-md overflow-y-auto bg-white p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-semibold uppercase text-indigo-700">
                  Drill-Down Diário · {selected.cell.date}
                </p>
                <h2 id="drilldown-titulo" className="mt-0.5 text-lg font-bold text-slate-900">
                  {selected.employee.fullName}
                </h2>
                <p className="text-xs text-slate-600">
                  CPF {formatCpf(selected.employee.cpf)} · {selected.employee.branchName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Fechar
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-[11px] text-slate-600">Trabalhado / Previsto</p>
                <p className="mt-1 font-mono text-sm font-bold text-slate-900">
                  {formatMinutesAsHours(selected.cell.workedClockMinutes)} /{' '}
                  {formatMinutesAsHours(selected.cell.expectedMinutes)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-[11px] text-slate-600">Extra / Déficit</p>
                <p className="mt-1 font-mono text-sm font-bold text-slate-900">
                  +{formatMinutesAsHours(selected.cell.overtimeMinutes)} / -
                  {formatMinutesAsHours(selected.cell.deficitMinutes)}
                </p>
              </div>
            </div>

            {selected.cell.flags.length > 0 ? (
              <div className="space-y-1.5">
                <h3 className="text-xs font-bold uppercase text-rose-800">Alertas CLT</h3>
                <div className="flex flex-wrap gap-1.5">
                  {selected.cell.flags.map((flag) => (
                    <span
                      key={flag}
                      className="rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-900"
                    >
                      {flag}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase text-slate-700">
                Linha do Tempo de Batidas ({selected.cell.punches.length})
              </h3>
              {selected.cell.punches.length === 0 ? (
                <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  Nenhuma batida registrada neste dia.
                </p>
              ) : (
                <ul className="space-y-2">
                  {selected.cell.punches.map((p) => (
                    <li
                      key={p.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-xs"
                    >
                      <div>
                        <div className="font-mono font-bold text-slate-900">
                          {formatDateTimeInTimeZone(p.punchedAtUtc, selected.employee.branchTimezone)}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          NSR #{formatNsr(p.nsr)} · {p.source} ({p.verificationMethod}) ·{' '}
                          {p.geofenceStatus}
                        </div>
                      </div>
                      <a
                        href={`/api/pdf/punch/${p.id}`}
                        className="rounded-md border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
                      >
                        PDF
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {selected.cell.adjustments.length > 0 ? (
              <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase text-slate-700">
                  Ajustes Vinculados ({selected.cell.adjustments.length})
                </h3>
                <ul className="space-y-2">
                  {selected.cell.adjustments.map((a) => (
                    <li
                      key={a.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs"
                    >
                      <div className="font-semibold text-slate-900">
                        {a.adjustmentType} ({a.status})
                      </div>
                      <div className="mt-0.5 text-slate-600">{a.reason}</div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
