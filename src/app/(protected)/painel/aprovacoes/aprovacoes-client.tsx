'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { formatCpf } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface PendingItem {
  kind: 'ADJUSTMENT' | 'VACATION';
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCpf: string;
  branchId: string;
  branchName: string;
  createdAt: string;
  summary: string;
  reason: string;
  status: string;
}

interface UnsignedTimesheetItem {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCpf: string;
  companyId: string;
  companyName: string;
  branchId: string;
  branchName: string;
  referenceMonth: string;
  closedAt: string;
}

interface HistoryItem {
  kind: 'ADJUSTMENT' | 'VACATION';
  id: string;
  employeeName: string;
  branchName: string;
  summary: string;
  status: string;
  reviewedAt: string | null;
  reviewNote: string | null;
}

interface AprovacoesClientProps {
  organizationName: string;
  counts: {
    pendingAdjustments: number;
    pendingVacations: number;
    unsignedTimesheets: number;
    totalPendingReviews: number;
    totalActionable: number;
  };
  branches: Array<{ id: string; name: string }>;
  pendingQueue: PendingItem[];
  unsignedTimesheets: UnsignedTimesheetItem[];
  recentHistory: HistoryItem[];
}

function itemKey(kind: 'ADJUSTMENT' | 'VACATION', id: string): string {
  return `${kind}:${id}`;
}

function formatDateTimeBr(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function AprovacoesClient({
  organizationName,
  counts,
  branches,
  pendingQueue,
  unsignedTimesheets,
  recentHistory,
}: AprovacoesClientProps) {
  const router = useRouter();
  const [tab, setTab] = useState<'PENDING' | 'UNSIGNED' | 'HISTORY'>('PENDING');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [kindFilter, setKindFilter] = useState<'ALL' | 'ADJUSTMENT' | 'VACATION'>('ALL');
  const [query, setQuery] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [rejectNote, setRejectNote] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const filteredPending = useMemo(() => {
    const q = query.trim().toLowerCase();
    const digits = query.replace(/\D/g, '');
    return pendingQueue.filter((item) => {
      if (branchFilter !== 'ALL' && item.branchId !== branchFilter) return false;
      if (kindFilter !== 'ALL' && item.kind !== kindFilter) return false;
      if (q.length > 0) {
        const matchName = item.employeeName.toLowerCase().includes(q);
        const matchSummary = item.summary.toLowerCase().includes(q);
        const matchCpf = digits.length > 0 && item.employeeCpf.includes(digits);
        if (!matchName && !matchSummary && !matchCpf) return false;
      }
      return true;
    });
  }, [pendingQueue, branchFilter, kindFilter, query]);

  const allVisibleSelected =
    filteredPending.length > 0 &&
    filteredPending.every((item) => selectedKeys.includes(itemKey(item.kind, item.id)));

  function toggleAllVisible() {
    if (allVisibleSelected) {
      setSelectedKeys([]);
    } else {
      setSelectedKeys(filteredPending.map((item) => itemKey(item.kind, item.id)));
    }
  }

  function toggleOne(key: string) {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  async function runBatchReview(decision: 'APPROVED' | 'REJECTED') {
    const chosen = filteredPending.filter((item) =>
      selectedKeys.includes(itemKey(item.kind, item.id)),
    );
    if (chosen.length === 0) return;

    if (decision === 'REJECTED' && rejectNote.trim().length < 5) {
      setShowRejectBox(true);
      setFeedback({
        kind: 'err',
        text: 'Informe um motivo de rejeição com pelo menos 5 caracteres.',
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/approvals/batch-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          reviewNote: decision === 'REJECTED' ? rejectNote.trim() : null,
          items: chosen.map((c) => ({ kind: c.kind, id: c.id })),
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        message?: string;
        succeeded?: Array<{ id: string }>;
        failed?: Array<{ id: string; message: string }>;
      } | null;

      if (!res.ok) {
        setFeedback({ kind: 'err', text: json?.message ?? 'Erro ao processar revisão em lote.' });
        return;
      }

      const okCount = json?.succeeded?.length ?? 0;
      const failCount = json?.failed?.length ?? 0;
      const failReasons =
        failCount > 0
          ? ` (${failCount} bloqueado(s): ${json?.failed?.[0]?.message ?? 'verifique permissões'})`
          : '';

      setFeedback({
        kind: failCount > 0 && okCount === 0 ? 'err' : 'ok',
        text: `${okCount} solicitação(ões) ${decision === 'APPROVED' ? 'aprovada(s)' : 'rejeitada(s)'}${failReasons}.`,
      });
      setSelectedKeys([]);
      setRejectNote('');
      setShowRejectBox(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleRemindUnsigned(item: UnsignedTimesheetItem) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/approvals/remind-unsigned', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          referenceMonth: item.referenceMonth,
          companyId: item.companyId,
          branchId: item.branchId,
        }),
      });
      const json = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setFeedback({ kind: 'err', text: json?.message ?? 'Erro ao enviar lembrete.' });
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `Lembrete de assinatura (${item.referenceMonth}) publicado no Mural para ${item.branchName}.`,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-700">
          Central de Aprovações · Governança RH
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          Aprovações — {organizationName}
        </h1>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-slate-600">Total Pendente</p>
          <p className="mt-1 font-mono text-2xl font-bold text-slate-900">
            {counts.totalPendingReviews}
          </p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-amber-800">Ajustes de Ponto</p>
          <p className="mt-1 font-mono text-2xl font-bold text-amber-900">
            {counts.pendingAdjustments}
          </p>
        </div>
        <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-indigo-800">Solicitações de Férias</p>
          <p className="mt-1 font-mono text-2xl font-bold text-indigo-900">
            {counts.pendingVacations}
          </p>
        </div>
        <div className="rounded-xl border border-rose-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-rose-800">Espelhos Sem Assinatura</p>
          <p className="mt-1 font-mono text-2xl font-bold text-rose-900">
            {counts.unsignedTimesheets}
          </p>
        </div>
      </div>

      {feedback ? (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Abas */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'PENDING'}
          onClick={() => setTab('PENDING')}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
            tab === 'PENDING'
              ? 'bg-indigo-600 text-white'
              : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          Pendentes ({counts.totalPendingReviews})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'UNSIGNED'}
          onClick={() => setTab('UNSIGNED')}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
            tab === 'UNSIGNED'
              ? 'bg-indigo-600 text-white'
              : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          Espelhos Sem Assinatura ({counts.unsignedTimesheets})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'HISTORY'}
          onClick={() => setTab('HISTORY')}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
            tab === 'HISTORY'
              ? 'bg-indigo-600 text-white'
              : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          Histórico ({recentHistory.length})
        </button>
      </div>

      {tab === 'PENDING' ? (
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          {/* Barra de filtros + acoes em lote */}
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 p-4 bg-slate-50/70">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="aprov-busca" className="block text-xs font-medium text-slate-700">
                  Buscar colaborador
                </label>
                <input
                  id="aprov-busca"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Nome ou CPF..."
                  className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                />
              </div>

              <div>
                <label htmlFor="aprov-filial" className="block text-xs font-medium text-slate-700">
                  Filial
                </label>
                <select
                  id="aprov-filial"
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(e.target.value)}
                  className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                >
                  <option value="ALL">Todas</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="aprov-tipo" className="block text-xs font-medium text-slate-700">
                  Tipo
                </label>
                <select
                  id="aprov-tipo"
                  value={kindFilter}
                  onChange={(e) =>
                    setKindFilter(e.target.value as 'ALL' | 'ADJUSTMENT' | 'VACATION')
                  }
                  className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                >
                  <option value="ALL">Todos</option>
                  <option value="ADJUSTMENT">Ajustes de Ponto</option>
                  <option value="VACATION">Férias</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || selectedKeys.length === 0}
                onClick={() => void runBatchReview('APPROVED')}
                className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                Aprovar Selecionados ({selectedKeys.length})
              </button>
              <button
                type="button"
                disabled={busy || selectedKeys.length === 0}
                onClick={() => setShowRejectBox((v) => !v)}
                className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
              >
                Rejeitar Selecionados
              </button>
            </div>
          </div>

          {showRejectBox && selectedKeys.length > 0 ? (
            <div className="flex flex-wrap items-end gap-3 border-b border-rose-200 bg-rose-50/70 px-4 py-3">
              <div className="flex-1 min-w-[220px]">
                <label
                  htmlFor="batch-reject-note"
                  className="block text-xs font-semibold text-rose-900"
                >
                  Motivo da rejeição em lote (mínimo 5 caracteres)
                </label>
                <input
                  id="batch-reject-note"
                  type="text"
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                  placeholder="Explique o motivo para os colaboradores..."
                  className="mt-1 w-full rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
              <button
                type="button"
                disabled={busy || rejectNote.trim().length < 5}
                onClick={() => void runBatchReview('REJECTED')}
                className="rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                Confirmar Rejeição
              </button>
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Selecionar todas as pendências visíveis"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                    />
                  </th>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Colaborador / Filial</th>
                  <th className="px-4 py-3">Solicitação</th>
                  <th className="px-4 py-3">Criado em</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPending.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-600">
                      Nenhuma solicitação pendente para os filtros selecionados.
                    </td>
                  </tr>
                ) : (
                  filteredPending.map((item) => {
                    const key = itemKey(item.kind, item.id);
                    return (
                      <tr key={key} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            aria-label={`Selecionar ${item.summary} de ${item.employeeName}`}
                            checked={selectedKeys.includes(key)}
                            onChange={() => toggleOne(key)}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                              item.kind === 'ADJUSTMENT'
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-indigo-100 text-indigo-900'
                            }`}
                          >
                            {item.kind === 'ADJUSTMENT' ? 'Ajuste' : 'Férias'}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{item.employeeName}</div>
                          <div className="text-xs text-slate-600">
                            {formatCpf(item.employeeCpf)} · {item.branchName}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{item.summary}</div>
                          <div className="text-xs text-slate-600">{item.reason}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700">
                          {formatDateTimeBr(item.createdAt)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'UNSIGNED' ? (
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">Colaborador</th>
                  <th className="px-4 py-3">Empresa / Filial</th>
                  <th className="px-4 py-3">Competência</th>
                  <th className="px-4 py-3">Fechado em</th>
                  <th className="px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {unsignedTimesheets.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-600">
                      Todos os espelhos fechados já foram assinados pelos colaboradores.
                    </td>
                  </tr>
                ) : (
                  unsignedTimesheets.map((ts) => (
                    <tr key={ts.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{ts.employeeName}</div>
                        <div className="font-mono text-xs text-slate-600">
                          {formatCpf(ts.employeeCpf)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <div>{ts.companyName}</div>
                        <div className="text-slate-600">{ts.branchName}</div>
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                        {ts.referenceMonth}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {formatDateTimeBr(ts.closedAt)}
                      </td>
                      <td className="px-4 py-3 text-right space-x-2">
                        <a
                          href={`/api/pdf/timesheet/${ts.id}`}
                          className="inline-flex rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          PDF Oficial
                        </a>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemindUnsigned(ts)}
                          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                        >
                          Lembrar no Mural
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'HISTORY' ? (
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Colaborador / Filial</th>
                  <th className="px-4 py-3">Resumo</th>
                  <th className="px-4 py-3">Decisão</th>
                  <th className="px-4 py-3">Revisado em</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentHistory.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-600">
                      Nenhuma revisão registrada recentemente.
                    </td>
                  </tr>
                ) : (
                  recentHistory.map((h) => (
                    <tr key={`${h.kind}:${h.id}`}>
                      <td className="px-4 py-3 text-xs font-semibold text-slate-700">
                        {h.kind === 'ADJUSTMENT' ? 'Ajuste' : 'Férias'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{h.employeeName}</div>
                        <div className="text-xs text-slate-600">{h.branchName}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-slate-900">{h.summary}</div>
                        {h.reviewNote ? (
                          <div className="text-xs text-slate-600">Obs.: {h.reviewNote}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            h.status === 'APPROVED'
                              ? 'bg-emerald-100 text-emerald-900'
                              : 'bg-rose-100 text-rose-900'
                          }`}
                        >
                          {h.status === 'APPROVED' ? 'Aprovado' : 'Rejeitado'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {formatDateTimeBr(h.reviewedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
