'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

type LivePresenceState =
  | 'WORKING'
  | 'ON_BREAK'
  | 'FINISHED'
  | 'VACATION'
  | 'DAY_OFF'
  | 'NOT_STARTED';

interface LiveEmployeeItem {
  employeeId: string;
  fullName: string;
  cpf: string;
  branchId: string;
  branchName: string;
  branchTimezone: string;
  scheduleName: string;
  state: LivePresenceState;
  isLate: boolean;
  lateMinutes: number;
  punchCount: number;
  firstPunchUtc: string | null;
  lastPunchUtc: string | null;
  warning: 'PUNCH_DURING_VACATION' | null;
}

interface LiveTeamSummary {
  total: number;
  working: number;
  onBreak: number;
  finished: number;
  vacation: number;
  dayOff: number;
  notStarted: number;
  late: number;
}

export interface LiveStatusInitialData {
  generatedAtUtc: string;
  summary: LiveTeamSummary;
  branches: Array<{ id: string; name: string }>;
  employees: LiveEmployeeItem[];
}

const STATE_META: Record<LivePresenceState, { label: string; badge: string }> = {
  WORKING: {
    label: 'Trabalhando',
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  ON_BREAK: {
    label: 'Em Intervalo',
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  FINISHED: {
    label: 'Encerrado',
    badge: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  VACATION: {
    label: 'Férias',
    badge: 'bg-purple-50 text-purple-800 border-purple-200',
  },
  DAY_OFF: {
    label: 'Folga',
    badge: 'bg-slate-100 text-slate-600 border-slate-200',
  },
  NOT_STARTED: {
    label: 'Sem Batida',
    badge: 'bg-slate-100 text-slate-700 border-slate-300',
  },
};

function formatTime(isoUtc: string | null, tz: string): string {
  if (!isoUtc) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(isoUtc));
  } catch {
    return isoUtc;
  }
}

export function LiveStatusClient({ initialData }: { initialData: LiveStatusInitialData }) {
  const [data, setData] = useState<LiveStatusInitialData>(initialData);
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [stateFilter, setStateFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [refreshing, setRefreshing] = useState(false);

  // Uma requisicao por vez: a anterior e abortada para nunca sobrescrever dados novos com antigos.
  const inflightRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    inflightRef.current?.abort();
    const controller = new AbortController();
    inflightRef.current = controller;
    setRefreshing(true);
    try {
      const res = await apiFetch('/api/panel/live-status', {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.ok) {
        const json = (await res.json()) as LiveStatusInitialData;
        setData(json);
      }
    } catch {
      // abortada ou falha de rede: mantem o ultimo estado valido
    } finally {
      if (inflightRef.current === controller) {
        inflightRef.current = null;
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refresh();
      }
    }, 15_000);
    // Ao voltar para a aba, atualiza na hora em vez de esperar o proximo ciclo
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      inflightRef.current?.abort();
    };
  }, [refresh]);

  const filtered = data.employees.filter((emp) => {
    if (branchFilter !== 'ALL' && emp.branchId !== branchFilter) return false;
    if (stateFilter === 'LATE') {
      if (!emp.isLate) return false;
    } else if (stateFilter === 'OUT') {
      if (emp.state === 'WORKING' || emp.state === 'ON_BREAK') return false;
    } else if (stateFilter !== 'ALL' && emp.state !== stateFilter) {
      return false;
    }
    if (searchQuery.trim().length > 0) {
      const q = searchQuery.trim().toLowerCase();
      if (!emp.fullName.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const outCount = Math.max(0, data.summary.total - data.summary.working - data.summary.onBreak);

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Equipe em Tempo Real (Hoje)
            </h2>
            <p className="text-xs text-slate-600">
              Atualizado às {formatTime(data.generatedAtUtc, 'America/Sao_Paulo')} · auto-refresh
              15s
            </p>
          </div>
        </div>

        {/* Abas rapidas estilo Jibble (Dentro / Em Pausa / Fora / Todos) + Busca */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filtro rápido de presença">
            {(
              [
                ['ALL', `Todos (${data.summary.total})`],
                ['WORKING', `Dentro (${data.summary.working})`],
                ['ON_BREAK', `Em Pausa (${data.summary.onBreak})`],
                ['OUT', `Fora (${outCount})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStateFilter(key)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  stateFilter === key
                    ? 'bg-indigo-700 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            aria-label="Buscar colaborador em tempo real"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar nome..."
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filtrar por filial"
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
          >
            <option value="ALL">Todas as filiais</option>
            {data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por status"
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
          >
            <option value="ALL">Todos os status</option>
            <option value="WORKING">Trabalhando</option>
            <option value="ON_BREAK">Em Intervalo</option>
            <option value="LATE">Atraso / Sem Entrada</option>
            <option value="FINISHED">Encerrado</option>
            <option value="VACATION">Férias</option>
            <option value="DAY_OFF">Folga</option>
          </select>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refresh()}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {refreshing ? 'Atualizando...' : 'Atualizar'}
          </button>
        </div>
      </div>

      {/* KPIs rapidos */}
      <div className="grid grid-cols-2 gap-3 border-b border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-6">
        <div className="rounded-xl border border-emerald-200 bg-white p-3">
          <p className="text-[11px] font-medium text-emerald-700">Trabalhando</p>
          <p className="mt-1 font-mono text-xl font-bold text-emerald-900">
            {data.summary.working}
          </p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-white p-3">
          <p className="text-[11px] font-medium text-amber-700">Em Intervalo</p>
          <p className="mt-1 font-mono text-xl font-bold text-amber-900">
            {data.summary.onBreak}
          </p>
        </div>
        <div className="rounded-xl border border-rose-200 bg-white p-3">
          <p className="text-[11px] font-medium text-rose-700">Atrasados</p>
          <p className="mt-1 font-mono text-xl font-bold text-rose-900">{data.summary.late}</p>
        </div>
        <div className="rounded-xl border border-sky-200 bg-white p-3">
          <p className="text-[11px] font-medium text-sky-700">Encerrados</p>
          <p className="mt-1 font-mono text-xl font-bold text-sky-900">{data.summary.finished}</p>
        </div>
        <div className="rounded-xl border border-purple-200 bg-white p-3">
          <p className="text-[11px] font-medium text-purple-700">Em Férias</p>
          <p className="mt-1 font-mono text-xl font-bold text-purple-900">
            {data.summary.vacation}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-[11px] font-medium text-slate-600">Total Ativos</p>
          <p className="mt-1 font-mono text-xl font-bold text-slate-900">{data.summary.total}</p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-2.5">Colaborador</th>
              <th className="px-4 py-2.5">Filial / Escala</th>
              <th className="px-4 py-2.5">Status Agora</th>
              <th className="px-4 py-2.5">1ª Batida</th>
              <th className="px-4 py-2.5">Última Batida</th>
              <th className="px-4 py-2.5">Marcações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-500">
                  Nenhum colaborador corresponde aos filtros selecionados.
                </td>
              </tr>
            ) : (
              filtered.map((emp) => {
                const meta = STATE_META[emp.state];
                return (
                  <tr key={emp.employeeId} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2.5 font-medium text-slate-900">{emp.fullName}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      {emp.branchName} · {emp.scheduleName}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${meta.badge}`}
                        >
                          {meta.label}
                        </span>
                        {emp.isLate ? (
                          <span className="inline-flex rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                            Atraso +{emp.lateMinutes}m
                          </span>
                        ) : null}
                        {emp.warning ? (
                          <span className="inline-flex rounded-full border border-red-400 bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-900">
                            {emp.warning}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                      {formatTime(emp.firstPunchUtc, emp.branchTimezone)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                      {formatTime(emp.lastPunchUtc, emp.branchTimezone)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                      {emp.punchCount}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
