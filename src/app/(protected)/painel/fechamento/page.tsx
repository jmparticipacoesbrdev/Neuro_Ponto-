import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getClosingDashboard } from '@/infrastructure/repositories/timesheets-repository';
import { FechamentoClient } from './fechamento-client';

interface FechamentoPageProps {
  searchParams: Promise<{ month?: string }>;
}

export default async function FechamentoPage({ searchParams }: FechamentoPageProps) {
  const params = await searchParams;
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const defaultMonth = new Date().toISOString().slice(0, 7);
  const referenceMonth =
    params.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month)
      ? params.month
      : defaultMonth;

  const dashboard = await getClosingDashboard(
    activeOrg.organizationId,
    referenceMonth,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
            Fechamento Mensal & Banco de Horas FIFO
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Fechamento — {activeOrg.organizationName}
          </h1>
        </div>

        <form method="GET" className="flex items-center gap-2">
          <label htmlFor="month" className="text-xs font-medium text-slate-600">
            Mes:
          </label>
          <input
            id="month"
            name="month"
            type="month"
            defaultValue={referenceMonth}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          />
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            Carregar
          </button>
        </form>
      </div>

      <FechamentoClient
        referenceMonth={dashboard.referenceMonth}
        rows={dashboard.rows}
        holidays={dashboard.holidays}
        companies={dashboard.companies}
        branches={dashboard.branches}
      />
    </div>
  );
}
