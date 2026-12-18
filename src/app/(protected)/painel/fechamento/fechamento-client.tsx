'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { formatCnpj, formatCpf, formatMinutesAsHours } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface ClosingRow {
  employeeId: string;
  fullName: string;
  cpf: string;
  companyName: string;
  branchName: string;
  timeBankPolicy: 'NONE' | 'BANK_6M' | 'BANK_12M';
  timesheetStatus: 'OPEN' | 'CLOSED' | 'SIGNED';
  timesheetId: string | null;
  periodEnded: boolean;
  pendingAdjustmentsCount: number;
  incompleteDaysCount: number;
  workedClockMinutes: number;
  overtime50Minutes: number;
  overtime100Minutes: number;
  deficitMinutes: number;
  closingBankBalanceMinutes: number;
  payrollOvertime50Minutes: number;
  payrollOvertime100Minutes: number;
}

interface HolidayItem {
  id: string;
  holidayDate: string;
  name: string;
  branchId: string | null;
}

interface BranchOption {
  id: string;
  name: string;
}

interface CompanyPolicyItem {
  id: string;
  tradeName: string;
  cnpj: string;
  timeBankPolicy: 'NONE' | 'BANK_6M' | 'BANK_12M';
}

interface FechamentoClientProps {
  referenceMonth: string;
  rows: ClosingRow[];
  holidays: HolidayItem[];
  companies: CompanyPolicyItem[];
  branches: BranchOption[];
}

export function FechamentoClient({
  referenceMonth,
  rows,
  holidays,
  companies,
  branches,
}: FechamentoClientProps) {
  const router = useRouter();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [holidayDate, setHolidayDate] = useState(`${referenceMonth}-25`);
  const [holidayName, setHolidayName] = useState('');
  const [holidayBranchId, setHolidayBranchId] = useState('');

  async function handleCloseTimesheet(employeeId: string, fullName: string) {
    setBusyKey(employeeId);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/timesheets/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId, referenceMonth }),
      });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setFeedback({ kind: 'err', text: payload?.message ?? 'Erro ao fechar espelho.' });
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `Espelho ${referenceMonth} de ${fullName} fechado e lancado no ledger FIFO.`,
      });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePolicyChange(companyId: string, policy: 'NONE' | 'BANK_6M' | 'BANK_12M') {
    setBusyKey(companyId);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/admin/companies', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: companyId, timeBankPolicy: policy }),
      });
      if (!res.ok) {
        setFeedback({ kind: 'err', text: 'Nao foi possivel atualizar a politica.' });
        return;
      }
      setFeedback({ kind: 'ok', text: 'Politica de Banco de Horas atualizada.' });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleAddHoliday(e: FormEvent) {
    e.preventDefault();
    setBusyKey('holiday');
    setFeedback(null);
    try {
      const res = await apiFetch('/api/admin/holidays', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holidayDate,
          name: holidayName,
          branchId: holidayBranchId || null,
        }),
      });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setFeedback({ kind: 'err', text: payload?.message ?? 'Erro ao cadastrar feriado.' });
        return;
      }
      setHolidayName('');
      setFeedback({ kind: 'ok', text: 'Feriado cadastrado.' });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteHoliday(id: string) {
    setBusyKey(id);
    try {
      await apiFetch('/api/admin/holidays', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Tabela de fechamento mensal */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Competencia {referenceMonth} — Consolidacao e Fechamento
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Colaborador</th>
                <th className="px-4 py-3">Politica</th>
                <th className="px-4 py-3">Trabalhado</th>
                <th className="px-4 py-3">HE 50% / 100%</th>
                <th className="px-4 py-3">Deficit</th>
                <th className="px-4 py-3">Saldo Banco</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Acao</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.employeeId}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{row.fullName}</div>
                    <div className="font-mono text-xs text-slate-500">
                      {formatCpf(row.cpf)} · {row.branchName}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{row.timeBankPolicy}</td>
                  <td className="px-4 py-3 font-mono text-xs">
                    {formatMinutesAsHours(row.workedClockMinutes)}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">
                    <span className="text-emerald-700">
                      {formatMinutesAsHours(row.overtime50Minutes)}
                    </span>{' '}
                    /{' '}
                    <span className="text-indigo-700">
                      {formatMinutesAsHours(row.overtime100Minutes)}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-rose-700">
                    {formatMinutesAsHours(row.deficitMinutes)}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                    {formatMinutesAsHours(row.closingBankBalanceMinutes)}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <span
                      className={`rounded-full px-2.5 py-0.5 font-semibold ${
                        row.timesheetStatus === 'SIGNED'
                          ? 'bg-emerald-50 text-emerald-700'
                          : row.timesheetStatus === 'CLOSED'
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {row.timesheetStatus}
                    </span>
                    {row.pendingAdjustmentsCount > 0 && (
                      <div className="mt-1 text-[11px] font-medium text-amber-700">
                        {row.pendingAdjustmentsCount} ajuste(s) pendente(s)
                      </div>
                    )}
                    {row.incompleteDaysCount > 0 && (
                      <div className="mt-0.5 text-[11px] text-rose-700">
                        {row.incompleteDaysCount} dia(s) incompleto(s)
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {row.timesheetStatus === 'OPEN' ? (
                      <button
                        type="button"
                        disabled={
                          !row.periodEnded || busyKey === row.employeeId || row.pendingAdjustmentsCount > 0
                        }
                        onClick={() => void handleCloseTimesheet(row.employeeId, row.fullName)}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {row.periodEnded ? 'Fechar Espelho' : 'Somente prévia'}
                      </button>
                    ) : row.timesheetId ? (
                      <a
                        href={`/api/pdf/timesheet/${row.timesheetId}`}
                        className="inline-flex rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                      >
                        Baixar PDF
                      </a>
                    ) : (
                      <span className="text-xs text-slate-500">Congelado</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Politica de Banco de Horas por empresa */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            Politica de Banco de Horas por Empresa (CLT Art. 59 §5º)
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            HE 100% (folgas/feriados) vai sempre direto para folha de pagamento.
          </p>
          <ul className="mt-4 divide-y divide-slate-100 text-sm">
            {companies.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium text-slate-900">{c.tradeName}</p>
                  <p className="font-mono text-xs text-slate-500">{formatCnpj(c.cnpj)}</p>
                </div>
                <select
                  aria-label={`Política de banco de horas — ${c.tradeName}`}
                  value={c.timeBankPolicy}
                  disabled={busyKey === c.id}
                  onChange={(e) =>
                    void handlePolicyChange(
                      c.id,
                      e.target.value as 'NONE' | 'BANK_6M' | 'BANK_12M',
                    )
                  }
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium"
                >
                  <option value="BANK_6M">Banco 6 meses (Acordo Ind.)</option>
                  <option value="BANK_12M">Banco 12 meses (ACT/CCT)</option>
                  <option value="NONE">Sem Banco (Tudo Folha)</option>
                </select>
              </li>
            ))}
          </ul>
        </section>

        {/* Calendario de Feriados (Nacional / Estadual / Municipal por Filial) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            Calendario de Feriados (Nacional / Filial)
          </h2>
          <form onSubmit={handleAddHoliday} className="mt-3 flex flex-wrap gap-2">
            <input
              aria-label="Data do feriado"
              type="date"
              required
              value={holidayDate}
              onChange={(e) => setHolidayDate(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
            <input
              aria-label="Nome do feriado"
              type="text"
              required
              placeholder="Nome do feriado"
              value={holidayName}
              onChange={(e) => setHolidayName(e.target.value)}
              className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
            <select
              aria-label="Abrangência do feriado (nacional ou filial)"
              value={holidayBranchId}
              onChange={(e) => setHolidayBranchId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="">Todas as filiais (Nacional)</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  Filial: {b.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={busyKey === 'holiday'}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Adicionar
            </button>
          </form>

          <ul className="mt-4 divide-y divide-slate-100 text-sm">
            {holidays.length === 0 ? (
              <li className="py-3 text-xs text-slate-500">Nenhum feriado cadastrado.</li>
            ) : (
              holidays.map((h) => {
                const branchLabel = h.branchId
                  ? branches.find((b) => b.id === h.branchId)?.name ?? 'Filial'
                  : 'Nacional';
                return (
                  <li key={h.id} className="flex items-center justify-between py-2">
                    <div>
                      <span className="font-mono text-xs font-semibold text-slate-700">
                        {h.holidayDate}
                      </span>
                      <span className="ml-2 text-slate-800">{h.name}</span>
                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                        {branchLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === h.id}
                      onClick={() => void handleDeleteHoliday(h.id)}
                      className="text-xs text-rose-600 hover:underline"
                    >
                      Remover
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}
