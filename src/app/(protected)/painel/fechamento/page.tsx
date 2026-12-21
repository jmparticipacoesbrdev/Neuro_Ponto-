import { PageHeader, buttonPrimary, inputClass } from '@/components/ui';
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
        <PageHeader
          title={<>Fechamento — {activeOrg.organizationName}</>}
        />

        <form method="GET" className="flex max-w-full flex-wrap items-center gap-2">
          <label htmlFor="month" className="basis-full text-sm font-medium text-slate-600 sm:basis-auto">
            Mês
          </label>
          <input
            id="month"
            name="month"
            type="month"
            defaultValue={referenceMonth}
            className={`${inputClass} min-w-0 flex-1 sm:w-auto sm:flex-none`}
          />
          <button
            type="submit"
            className={buttonPrimary}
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
