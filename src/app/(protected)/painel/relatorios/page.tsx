import Link from 'next/link';
import { PAYROLL_COLUMNS, PayrollDataError } from '@/domain/payroll/payroll-export';
import { getUnifiedExportHistory } from '@/infrastructure/repositories/approvals-repository';
import {
  getPayrollReport,
  listPayrollFilterOptions,
  type PayrollReport,
} from '@/infrastructure/repositories/payroll-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { formatCnpj, formatCpf, formatMinutesAsHours } from '@/lib/formatters';

interface RelatoriosPageProps {
  searchParams: Promise<{
    companyId?: string;
    branchId?: string;
    month?: string;
    tab?: string;
    q?: string;
  }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function previousMonthInSaoPaulo(): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).format(new Date());
  const [y, m] = today.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(y, m - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-bold text-slate-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-600">{hint}</p>}
    </div>
  );
}

export default async function RelatoriosPage({ searchParams }: RelatoriosPageProps) {
  const params = await searchParams;
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const activeTab = params.tab === 'historico' ? 'historico' : 'resumo';
  const searchQuery = (params.q ?? '').trim();

  const [options, exportHistory] = await Promise.all([
    listPayrollFilterOptions(activeOrg.organizationId),
    activeTab === 'historico'
      ? getUnifiedExportHistory(activeOrg.organizationId)
      : Promise.resolve([]),
  ]);
  const companyId =
    params.companyId && UUID.test(params.companyId)
      ? params.companyId
      : (options.companies[0]?.id ?? null);
  const branchId = params.branchId && UUID.test(params.branchId) ? params.branchId : null;
  const month = params.month && MONTH.test(params.month) ? params.month : previousMonthInSaoPaulo();

  let report: PayrollReport | null = null;
  let dataError: string | null = null;
  if (activeTab === 'resumo' && companyId) {
    try {
      report = await getPayrollReport({
        organizationId: activeOrg.organizationId,
        companyId,
        referenceMonth: month,
        branchId,
      });
    } catch (error) {
      dataError =
        error instanceof PayrollDataError ? error.message : 'Falha ao carregar o relatório.';
    }
  }

  const tabHref = (target: 'resumo' | 'historico') => {
    const q = new URLSearchParams();
    if (companyId) q.set('companyId', companyId);
    if (branchId) q.set('branchId', branchId);
    q.set('month', month);
    if (target === 'historico') q.set('tab', 'historico');
    return `/painel/relatorios?${q.toString()}`;
  };

  const filteredLines = report
    ? report.lines.filter((line) => {
        if (!searchQuery) return true;
        const lower = searchQuery.toLowerCase();
        const digits = searchQuery.replace(/\D/g, '');
        return (
          line.employeeName.toLowerCase().includes(lower) ||
          (digits.length > 0 && line.employeeCpf.includes(digits))
        );
      })
    : [];

  const exportQuery = (format: 'csv' | 'xlsx') => {
    const q = new URLSearchParams({ companyId: companyId ?? '', month, format });
    if (branchId) q.set('branchId', branchId);
    return `/api/payroll/export?${q.toString()}`;
  };
  const companyName = (id: string) =>
    options.companies.find((c) => c.id === id)?.legalName ?? '';
  const kpis = report?.kpis;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-700">
          Relatórios gerenciais · Exportação de folha
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          Relatórios — {activeOrg.organizationName}
        </h1>
      </div>

      {/* Sub-abas: Resumo da Folha vs Historico Unificado de Exportacoes */}
      <nav aria-label="Abas de relatórios" className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        <Link
          href={tabHref('resumo')}
          aria-current={activeTab === 'resumo' ? 'page' : undefined}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
            activeTab === 'resumo'
              ? 'bg-indigo-700 text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          Resumo & Folha
        </Link>
        <Link
          href={tabHref('historico')}
          aria-current={activeTab === 'historico' ? 'page' : undefined}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
            activeTab === 'historico'
              ? 'bg-indigo-700 text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          Histórico de Exportações
        </Link>
      </nav>

      {activeTab === 'historico' ? (
        <section
          aria-labelledby="historico-exportacoes-titulo"
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
        >
          <div className="border-b border-slate-200 px-5 py-4">
            <h2
              id="historico-exportacoes-titulo"
              className="text-base font-semibold text-slate-900"
            >
              Arquivos Exportados (Folha CSV/XLSX & Fiscais AFD/AEJ)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Trilha imutável consolidada das exportações realizadas nesta organização.
            </p>
          </div>
          {exportHistory.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-slate-600">
              Nenhuma exportação registrada ainda.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                  <tr>
                    <th scope="col" className="px-4 py-3">Categoria / Formato</th>
                    <th scope="col" className="px-4 py-3">Empresa</th>
                    <th scope="col" className="px-4 py-3">Competência / Período</th>
                    <th scope="col" className="px-4 py-3">Registros</th>
                    <th scope="col" className="px-4 py-3">Hash SHA-256</th>
                    <th scope="col" className="px-4 py-3">Exportado em</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {exportHistory.map((item) => (
                    <tr key={`${item.category}:${item.id}`}>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            item.category === 'FISCAL'
                              ? 'bg-indigo-100 text-indigo-900'
                              : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {item.category === 'FISCAL' ? 'Fiscal' : 'Folha'} · {item.format}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-900">{item.companyName}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {item.referenceLabel}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {item.recordCount ?? '—'}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {item.fileHash ? `${item.fileHash.slice(0, 16)}…` : '—'}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {new Intl.DateTimeFormat('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }).format(new Date(item.exportedAt))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <>

      <form
        method="GET"
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="relatorio-empresa" className="text-xs font-medium text-slate-600">
            Empresa
          </label>
          <select
            id="relatorio-empresa"
            name="companyId"
            defaultValue={companyId ?? ''}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          >
            {options.companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.legalName} ({formatCnpj(c.cnpj)})
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="relatorio-filial" className="text-xs font-medium text-slate-600">
            Filial
          </label>
          <select
            id="relatorio-filial"
            name="branchId"
            defaultValue={branchId ?? ''}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          >
            <option value="">Todas as filiais</option>
            {options.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} — {companyName(b.companyId)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="relatorio-competencia" className="text-xs font-medium text-slate-600">
            Competência
          </label>
          <input
            id="relatorio-competencia"
            name="month"
            type="month"
            defaultValue={month}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="relatorio-busca" className="text-xs font-medium text-slate-600">
            Colaborador
          </label>
          <input
            id="relatorio-busca"
            name="q"
            type="text"
            defaultValue={searchQuery}
            placeholder="Nome ou CPF..."
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
        >
          Filtrar
        </button>
      </form>

      {!companyId && (
        <p role="status" className="text-sm text-slate-600">
          Nenhuma empresa cadastrada na organização.
        </p>
      )}
      {dataError && (
        <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          {dataError}
        </p>
      )}
      {companyId && !dataError && !report && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Filial não pertence à empresa selecionada.
        </p>
      )}

      {report && kpis && (
        <>
          <section aria-labelledby="kpis-titulo" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="kpis-titulo" className="text-base font-semibold text-slate-900">
                Indicadores de {month}
                {report.branch ? ` · ${report.branch.name}` : ''}
              </h2>
              <div className="flex gap-2">
                <a
                  href={exportQuery('csv')}
                  download
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-100"
                >
                  Baixar CSV
                </a>
                <a
                  href={exportQuery('xlsx')}
                  download
                  className="rounded-lg bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-600"
                >
                  Baixar XLSX
                </a>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi
                label="Espelhos fechados"
                value={String(kpis.closedTimesheetsCount)}
                hint={`${kpis.openTimesheetsCount} não fechado(s)`}
              />
              <Kpi
                label="Absenteísmo"
                value={
                  kpis.absenteeismPercent === null
                    ? '—'
                    : `${kpis.absenteeismPercent.toFixed(2).replace('.', ',')}%`
                }
                hint={`${formatMinutesAsHours(kpis.absenceMinutes)} de ${formatMinutesAsHours(kpis.expectedMinutes)}`}
              />
              <Kpi
                label="Horas extras geradas"
                value={formatMinutesAsHours(kpis.overtimeTotalMinutes)}
                hint={`50%: ${formatMinutesAsHours(kpis.overtime50Minutes)} · 100%: ${formatMinutesAsHours(kpis.overtime100Minutes)}`}
              />
              <Kpi
                label="Alertas de jornada"
                value={String(kpis.intrajornadaAlerts + kpis.interjornadaAlerts)}
                hint={`Intrajornada: ${kpis.intrajornadaAlerts} · Interjornada: ${kpis.interjornadaAlerts} · Dias incompletos: ${kpis.incompleteDays}`}
              />
            </div>
          </section>

          {report.openEmployees.length > 0 && (
            <div
              role="status"
              className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              <strong>{report.openEmployees.length} espelho(s) não fechado(s)</strong> ficam fora
              da exportação: {report.openEmployees.map((e) => e.fullName).join(', ')}.
            </div>
          )}

          <section
            aria-labelledby="verbas-titulo"
            className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
          >
            <h2 id="verbas-titulo" className="border-b border-slate-200 px-5 py-4 text-base font-semibold text-slate-900">
              Verbas de folha por colaborador
            </h2>
            {filteredLines.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-600">
                Nenhum espelho fechado para a competência.
              </p>
            ) : (
              <div
                className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                role="region"
                aria-labelledby="verbas-titulo"
                tabIndex={0}
              >
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                    <tr>
                      <th scope="col" className="px-3 py-2">Colaborador</th>
                      <th scope="col" className="px-3 py-2">Filial</th>
                      <th scope="col" className="px-3 py-2">Status</th>
                      {PAYROLL_COLUMNS.map((c) => (
                        <th key={c.code} scope="col" className="px-3 py-2" title={c.label}>
                          <abbr title={c.label}>{c.code}</abbr>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredLines.map((line) => (
                      <tr key={line.timesheetId}>
                        <th scope="row" className="px-3 py-2 font-medium text-slate-900">
                          {line.employeeName}
                          <span className="block text-xs font-normal text-slate-600">
                            {formatCpf(line.employeeCpf)}
                          </span>
                        </th>
                        <td className="px-3 py-2 text-slate-700">{line.branchName}</td>
                        <td className="px-3 py-2 text-slate-700">
                          {line.status === 'SIGNED' ? 'Assinado' : 'Fechado'}
                        </td>
                        {PAYROLL_COLUMNS.map((c) => (
                          <td key={c.code} className="px-3 py-2 tabular-nums text-slate-700">
                            {c.unit === 'days'
                              ? line.verbas[c.code]
                              : formatMinutesAsHours(line.verbas[c.code])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section
            aria-labelledby="ferias-alertas-titulo"
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
          >
            <h2 id="ferias-alertas-titulo" className="text-base font-semibold text-slate-900">
              Alertas de férias (período concessivo)
            </h2>
            {report.vacationAlerts.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">
                Nenhum período concessivo vencido ou a vencer em 60 dias.
              </p>
            ) : (
              <ul className="mt-3 space-y-2 text-sm">
                {report.vacationAlerts.map((a) => (
                  <li
                    key={`${a.employeeId}-${a.acquisitionStart}`}
                    className={`rounded-lg border px-3 py-2 ${
                      a.severity === 'EXPIRED'
                        ? 'border-rose-300 bg-rose-50 text-rose-900'
                        : 'border-amber-300 bg-amber-50 text-amber-900'
                    }`}
                  >
                    <strong>{a.employeeName}</strong> — {a.pendingDays} dia(s) pendente(s) do
                    período aquisitivo {a.acquisitionStart} a {a.acquisitionEnd};{' '}
                    {a.severity === 'EXPIRED'
                      ? `concessivo vencido em ${a.concessionLimit} (férias em dobro, CLT art. 137).`
                      : `concessivo vence em ${a.concessionLimit} (${a.daysUntilLimit} dia(s)).`}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <p className="text-xs text-slate-600">
        Valores extraídos dos espelhos fechados (congelados). Exportação em horas centesimais
        (CSV) e horas decimais (XLSX); dias para férias e abono pecuniário. Exibição em tela em
        horas e minutos.
      </p>
        </>
      )}
    </div>
  );
}
