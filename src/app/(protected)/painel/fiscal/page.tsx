import {
  getFiscalDashboard,
  fiscalSetupMessage,
} from '@/infrastructure/repositories/fiscal-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { FiscalClient } from './fiscal-client';

export default async function FiscalPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const data = await getFiscalDashboard(activeOrg.organizationId);

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
          Portaria MTE nº 671/2021 · Exportacao Fiscal
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          AFD (REP-P) & AEJ — {activeOrg.organizationName}
        </h1>
      </div>

      <FiscalClient
        companies={data.companies}
        logs={data.logs}
        afdIssue={fiscalSetupMessage('AFD')}
        aejIssue={fiscalSetupMessage('AEJ')}
      />
    </div>
  );
}
