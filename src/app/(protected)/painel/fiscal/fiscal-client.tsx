'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatCnpj, formatDateTimeInTimeZone } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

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
  afdIssue,
  aejIssue,
}: {
  companies: CompanyOption[];
  logs: ExportLogView[];
  afdIssue: string | null;
  aejIssue: string | null;
}) {
  const router = useRouter();
  const today = new Date();
  const nowMonth =
    String(today.getFullYear()) + '-' + String(today.getMonth() + 1).padStart(2, '0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [companyId, setCompanyId] = useState(companies[0]?.id ?? '');
  const [afdStart, setAfdStart] = useState(`${nowMonth}-01`);
  const [afdEnd, setAfdEnd] = useState(
    `${nowMonth}-${String(new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()).padStart(2, '0')}`,
  );
  const [aejMonth, setAejMonth] = useState(nowMonth);

  async function triggerDownload(url: string) {
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch(url, { cache: 'no-store' });
      if (!response.ok || response.headers.get('content-type') !== 'application/zip') {
        const message = await response.json().catch(() => null);
        setError(message?.message ?? 'Falha ao emitir o arquivo.');
        return;
      }
      const a = document.createElement('a');
      a.download =
        response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ??
        'fiscal.zip';
      a.href = URL.createObjectURL(await response.blob());
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      router.refresh();
    } catch {
      setError('Não foi possível concluir o download. Confira o histórico antes de repetir.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {(afdIssue || aejIssue) && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <h2 className="font-semibold">Configuração fiscal pendente</h2>
          {afdIssue && <p>{afdIssue}</p>}
          {aejIssue && aejIssue !== afdIssue && <p>{aejIssue}</p>}
        </section>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-800">
          {error}
        </p>
      )}
      {busy && <p role="status">Gerando, assinando e registrando a emissão…</p>}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Exportar AFD (REP-P) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            AFD — Arquivo Fonte de Dados (REP-P)
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Leiaute 004. O ZIP contém o TXT e a assinatura destacada (.p7s).
          </p>

          <div className="mt-4 space-y-3">
            <select
              aria-label="Empresa do arquivo fiscal"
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
                aria-label="Data inicial do AFD"
                type="date"
                value={afdStart}
                onChange={(e) => setAfdStart(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                aria-label="Data final do AFD"
                type="date"
                value={afdEnd}
                onChange={(e) => setAfdEnd(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="button"
              disabled={
                busy || !companyId || !!afdIssue || !afdStart || !afdEnd || afdStart > afdEnd
              }
              onClick={() =>
                triggerDownload(
                  `/api/fiscal/afd?companyId=${companyId}&start=${afdStart}&end=${afdEnd}`,
                )
              }
              className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              Baixar AFD assinado (.zip)
            </button>
          </div>
        </section>

        {/* Exportar AEJ */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            AEJ — Arquivo Eletrônico de Jornada
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Leiaute 002. Requer espelhos fechados. O ZIP contém o TXT e a assinatura destacada
            (.p7s).
          </p>

          <div className="mt-4 space-y-3">
            <select
              aria-label="Empresa do arquivo fiscal"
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
              aria-label="Competência do AEJ"
              type="month"
              value={aejMonth}
              onChange={(e) => setAejMonth(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={busy || !companyId || !!aejIssue || !aejMonth}
              onClick={() =>
                triggerDownload(`/api/fiscal/aej?companyId=${companyId}&month=${aejMonth}`)
              }
              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              Baixar AEJ assinado (.zip)
            </button>
          </div>
        </section>
      </div>

      {/* Historico auditavel de exportacoes */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Histórico de emissões fiscais</h2>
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
