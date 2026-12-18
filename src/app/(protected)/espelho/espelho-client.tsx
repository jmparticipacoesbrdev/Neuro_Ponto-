'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  formatCnpj,
  formatCpf,
  formatDateTimeInTimeZone,
  formatMinutesAsHours,
} from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface CreditLotView {
  referenceMonth: string;
  expiresAt: string;
  originalMinutes: number;
  remainingMinutes: number;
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
    days?: TimesheetDayView[];
  };
}

interface EspelhoClientProps {
  bankBalanceMinutes: number;
  openLots: CreditLotView[];
  timesheets: TimesheetView[];
}

export function EspelhoClient({
  bankBalanceMinutes,
  openLots,
  timesheets,
}: EspelhoClientProps) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string>(timesheets[0]?.id ?? '');
  const [expandedDay, setExpandedDay] = useState<string | null>(null);
  const [cpfConfirm, setCpfConfirm] = useState('');
  const [signing, setSigning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selected = timesheets.find((t) => t.id === selectedId) ?? timesheets[0] ?? null;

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
        setErrorMsg(payload?.message ?? 'Nao foi possivel assinar o espelho.');
        return;
      }
      setCpfConfirm('');
      router.refresh();
    } finally {
      setSigning(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Resumo do Banco de Horas FIFO */}
      <section className="no-print rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
              Banco de Horas · Ledger FIFO
            </p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">
              Saldo Atual:{' '}
              <span
                className={`font-mono ${
                  bankBalanceMinutes >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {bankBalanceMinutes > 0 ? '+' : ''}
                {formatMinutesAsHours(bankBalanceMinutes)}
              </span>
            </h1>
          </div>

          {openLots.length > 0 && (
            <div className="text-right text-xs text-slate-600">
              <p className="font-semibold text-slate-800">Proximos vencimentos de credito:</p>
              {openLots.slice(0, 3).map((lot) => (
                <p key={`${lot.referenceMonth}-${lot.expiresAt}`} className="font-mono">
                  {lot.referenceMonth}: +{formatMinutesAsHours(lot.remainingMinutes)} vence em{' '}
                  {lot.expiresAt}
                </p>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Seletor de competencias fechadas */}
      {timesheets.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Nenhum espelho de ponto mensal foi fechado pelo RH ainda.
        </div>
      ) : (
        <>
          <div className="no-print flex flex-wrap gap-2">
            {timesheets.map((ts) => (
              <button
                key={ts.id}
                type="button"
                onClick={() => {
                  setSelectedId(ts.id);
                  setErrorMsg(null);
                }}
                className={`rounded-lg border px-3.5 py-2 text-sm font-medium ${
                  selected?.id === ts.id
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {ts.referenceMonth} · {ts.status === 'SIGNED' ? 'Assinado' : 'Aguardando Assinatura'}
              </button>
            ))}
          </div>

          {selected && (
            <section className="print-only-card rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
                    Espelho de Ponto Mensal · {selected.referenceMonth}
                  </p>
                  <h2 className="mt-0.5 text-xl font-bold text-slate-900">
                    {selected.snapshot.employeeFullName}
                  </h2>
                  <p className="text-xs text-slate-600">
                    CPF {formatCpf(selected.snapshot.employeeCpf ?? '')} ·{' '}
                    {selected.snapshot.companyLegalName} (CNPJ{' '}
                    {formatCnpj(selected.snapshot.companyCnpj ?? '')})
                  </p>
                  <p className="text-xs text-slate-500">
                    Filial: {selected.snapshot.branchName} · Escala: {selected.snapshot.scheduleName} ·
                    Periodo: {selected.periodStart} a {selected.periodEnd}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                      selected.status === 'SIGNED'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-amber-200 bg-amber-50 text-amber-800'
                    }`}
                  >
                    {selected.status === 'SIGNED' ? 'ASSINADO ELETRONICAMENTE' : 'FECHADO'}
                  </span>
                  <a
                    href={`/api/pdf/timesheet/${selected.id}`}
                    className="no-print rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    Baixar PDF Oficial
                  </a>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="no-print rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Imprimir
                  </button>
                </div>
              </div>

              {/* Totais do mes */}
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-6">
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] text-slate-500">Trabalhado</p>
                  <p className="font-mono text-sm font-bold text-slate-900">
                    {formatMinutesAsHours(Number(selected.totals.workedClockMinutes ?? 0))}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] text-slate-500">Previsto</p>
                  <p className="font-mono text-sm font-bold text-slate-900">
                    {formatMinutesAsHours(Number(selected.totals.expectedMinutes ?? 0))}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] text-slate-500">HE 50%</p>
                  <p className="font-mono text-sm font-bold text-emerald-700">
                    {formatMinutesAsHours(Number(selected.totals.overtime50Minutes ?? 0))}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] text-slate-500">HE 100% (Folha)</p>
                  <p className="font-mono text-sm font-bold text-indigo-700">
                    {formatMinutesAsHours(Number(selected.totals.overtime100Minutes ?? 0))}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] text-slate-500">Deficit</p>
                  <p className="font-mono text-sm font-bold text-rose-700">
                    {formatMinutesAsHours(Number(selected.totals.deficitMinutes ?? 0))}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="text-[11px] text-slate-500">Saldo Banco</p>
                  <p className="font-mono text-sm font-bold text-slate-900">
                    {formatMinutesAsHours(Number(selected.totals.closingBankBalanceMinutes ?? 0))}
                  </p>
                </div>
              </div>

              {selected.totals.standbyMinutes != null && (
                <p className="mt-3 text-sm">
                  Sobreaviso em espera {formatMinutesAsHours(Number(selected.totals.standbyMinutes))}
                  {' · '}Equivalente a 1/3 {formatMinutesAsHours(Number(selected.totals.standbyEquivalentPayMinutes))}
                  {' · '}Acionamentos {formatMinutesAsHours(Number(selected.totals.activatedWorkedMinutes))}
                  {' · '}Déficit interjornada {formatMinutesAsHours(Number(selected.totals.interjornadaDeficitMinutes))}
                </p>
              )}

              {/* Tabela dia a dia */}
              <div className="mt-5 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 uppercase text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Data</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Trabalhado</th>
                      <th className="px-3 py-2">Noturno (+Red)</th>
                      <th className="px-3 py-2">Extra</th>
                      <th className="px-3 py-2">Deficit</th>
                      <th className="px-3 py-2">Flags</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(selected.snapshot.days ?? []).map((d) => {
                      const isOpen = expandedDay === d.shiftDate;
                      return (
                        <tr
                          key={d.shiftDate}
                          className={isOpen ? 'bg-indigo-50/60' : 'hover:bg-slate-50/70'}
                        >
                          <td className="px-3 py-2 font-mono font-medium text-slate-800">
                            <button
                              type="button"
                              onClick={() => setExpandedDay(isOpen ? null : d.shiftDate)}
                              className="underline decoration-dotted underline-offset-2 hover:text-indigo-700"
                            >
                              {d.shiftDate}
                            </button>
                          </td>
                          <td className="px-3 py-2 text-slate-700">{d.status}</td>
                          <td className="px-3 py-2 font-mono">
                            {formatMinutesAsHours(d.workedClockMinutes)}
                          </td>
                          <td className="px-3 py-2 font-mono">
                            {formatMinutesAsHours(d.nightClockMinutes)} (+{d.nightReductionMinutes}m)
                          </td>
                          <td className="px-3 py-2 font-mono text-emerald-700">
                            {formatMinutesAsHours(d.overtimeMinutes)}
                          </td>
                          <td className="px-3 py-2 font-mono text-rose-700">
                            {formatMinutesAsHours(d.deficitMinutes)}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-slate-600">
                            {d.flags.length > 0 ? d.flags.join(', ') : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {expandedDay ? (() => {
                const detail = (selected.snapshot.days ?? []).find((d) => d.shiftDate === expandedDay);
                if (!detail) return null;
                return (
                  <div className="no-print mt-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 text-xs text-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <strong className="text-indigo-900">
                        Detalhe do dia {detail.shiftDate} ({detail.status})
                      </strong>
                      <button
                        type="button"
                        onClick={() => setExpandedDay(null)}
                        className="text-xs font-semibold text-indigo-800 underline"
                      >
                        Fechar
                      </button>
                    </div>
                    <p>
                      Previsto: <strong className="font-mono">{formatMinutesAsHours(detail.expectedMinutes)}</strong> ·
                      Trabalhado: <strong className="font-mono">{formatMinutesAsHours(detail.workedClockMinutes)}</strong> ·
                      Noturno: <strong className="font-mono">{formatMinutesAsHours(detail.nightClockMinutes)} (+{detail.nightReductionMinutes}m)</strong> ·
                      Abonado: <strong className="font-mono">{formatMinutesAsHours(detail.excusedMinutes ?? 0)}</strong>
                    </p>
                    {detail.flags.length > 0 ? (
                      <p className="text-rose-800">Alertas: {detail.flags.join(', ')}</p>
                    ) : null}
                  </div>
                );
              })() : null}

              {/* Bloco de integridade e assinatura eletronica */}
              <div className="mt-6 space-y-3 border-t border-slate-200 pt-4 text-xs">
                <div>
                  <span className="font-semibold text-slate-600">Hash do Espelho (SHA-256):</span>
                  <p className="mt-0.5 break-all rounded bg-slate-50 p-2 font-mono text-slate-800">
                    {selected.timesheetHash}
                  </p>
                </div>

                {selected.status === 'SIGNED' && selected.signatureHash ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
                    <p className="font-semibold">
                      Assinado eletronicamente em{' '}
                      {selected.signedAt
                        ? formatDateTimeInTimeZone(
                            selected.signedAt,
                            selected.snapshot.branchTimezone ?? 'America/Sao_Paulo',
                          )
                        : ''}
                    </p>
                    <p className="mt-1 break-all font-mono text-[11px]">
                      Hash da Assinatura (SHA-256): {selected.signatureHash}
                    </p>
                  </div>
                ) : (
                  <form
                    onSubmit={handleSign}
                    className="no-print rounded-xl border border-indigo-200 bg-indigo-50 p-4"
                  >
                    <p className="font-semibold text-indigo-950">
                      Confirmacao de Assinatura Eletronica do Espelho ({selected.referenceMonth})
                    </p>
                    <p className="mt-1 text-indigo-900">
                      Confirme seu CPF abaixo para assinar eletronicamente este espelho. Apos
                      assinado, o documento torna-se permanentemente imutavel.
                    </p>
                    {errorMsg && (
                      <p className="mt-2 rounded bg-red-100 px-2.5 py-1.5 text-red-800">
                        {errorMsg}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <input
                        aria-label="CPF para assinatura eletrônica do espelho"
                        type="text"
                        required
                        placeholder="Digite seu CPF (000.000.000-00)"
                        value={cpfConfirm}
                        onChange={(e) => setCpfConfirm(e.target.value)}
                        className="rounded-lg border border-indigo-300 bg-white px-3 py-2 font-mono text-sm text-slate-900"
                      />
                      <button
                        type="submit"
                        disabled={signing}
                        className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                      >
                        {signing ? 'Assinando...' : 'Assinar Espelho Eletronicamente'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
