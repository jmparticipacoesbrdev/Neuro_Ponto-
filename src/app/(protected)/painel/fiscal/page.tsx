import { PageHeader } from '@/components/ui';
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
      <PageHeader
        title={<>AFD (REP-P) & AEJ — {activeOrg.organizationName}</>}
        subtitle={<>Portaria MTE nº 671/2021 · Exportacao Fiscal</>}
      />

      <FiscalClient
        companies={data.companies}
        logs={data.logs}
        afdIssue={fiscalSetupMessage('AFD')}
        aejIssue={fiscalSetupMessage('AEJ')}
      />
    </div>
  );
}
