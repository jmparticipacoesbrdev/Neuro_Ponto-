'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatCnpj, formatDateTimeInTimeZone } from '@/lib/formatters';

interface CompanyOption {
  id: string;
  legalName: string;
  tradeName: string;
  cnpj: string;
}

interface ExportLogView {
  id: string;
  exportType: 'AFD' | 'AEJ';
  companyName: string;
  companyCnpj: string;
  periodStart: string;
  periodEnd: string;
  recordCount: number;
  fileSha256: string;
  exportedAt: string;
}

export function FiscalClient({
  companies,
  logs,
}: {
  companies: CompanyOption[];
  logs: ExportLogView[];
}) {
  const router = useRouter();
  const nowMonth = new Date().toISOString().slice(0, 7);
  const [companyId, setCompanyId] = useState(companies[0]?.id ?? '');
  const [afdStart, setAfdStart] = useState(`${nowMonth}-01`);
  const [afdEnd, setAfdEnd] = useState(`${nowMonth}-31`);
  const [aejMonth, setAejMonth] = useState(nowMonth);

  function triggerDownload(url: string) {
    window.location.href = url;
    setTimeout(() => router.refresh(), 1200);
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Exportar AFD (REP-P) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            AFD — Arquivo Fonte de Dados (REP-P)
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Layout posicional CRLF com Registro 1 (CRC-16), Registros 7 (NSR + SHA-256) e Trailer 9.
          </p>

          <div className="mt-4 space-y-3">
            <select
              value={companyId}
              onChange={(e) => setCompanyId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.tradeName} — CNPJ {formatCnpj(c.cnpj)}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-3">
              <input
                type="date"
                value={afdStart}
                onChange={(e) => setAfdStart(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="date"
                value={afdEnd}
                onChange={(e) => setAfdEnd(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="button"
              disabled={!companyId}
              onClick={() =>
                triggerDownload(
                  `/api/fiscal/afd?companyId=${companyId}&start=${afdStart}&end=${afdEnd}`,
                )
              }
              className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              Baixar AFD (.txt)
            </button>
          </div>
        </section>

        {/* Exportar AEJ */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            AEJ — Arquivo Eletronico de Jornada
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Layout delimitado por pipe (01..99) com marcacoes originais (O), incluidas (I),
            desconsideradas (D), ferias e saldos de Banco de Horas.
          </p>

          <div className="mt-4 space-y-3">
            <select
              value={companyId}
              onChange={(e) => setCompanyId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.tradeName} — CNPJ {formatCnpj(c.cnpj)}
                </option>
              ))}
            </select>
            <input
              type="month"
              value={aejMonth}
              onChange={(e) => setAejMonth(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={!companyId}
              onClick={() =>
                triggerDownload(`/api/fiscal/aej?companyId=${companyId}&month=${aejMonth}`)
              }
              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              Baixar AEJ (.txt)
            </button>
          </div>
        </section>
      </div>

      {/* Historico auditavel de exportacoes */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Historico Auditavel de Exportacoes Fiscais (Append-Only)
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Tipo</th>
                <th className="px-4 py-3">Empresa</th>
                <th className="px-4 py-3">Periodo</th>
                <th className="px-4 py-3">Registros</th>
                <th className="px-4 py-3">SHA-256 do Arquivo</th>
                <th className="px-4 py-3">Data</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                    Nenhuma exportacao fiscal gerada ainda.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-3 font-mono font-semibold text-indigo-700">
                      {l.exportType}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{l.companyName}</div>
                      <div className="font-mono text-xs text-slate-500">
                        {formatCnpj(l.companyCnpj)}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {l.periodStart} a {l.periodEnd}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{l.recordCount}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">
                      {l.fileSha256.slice(0, 16)}…
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {formatDateTimeInTimeZone(l.exportedAt, 'America/Sao_Paulo')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
