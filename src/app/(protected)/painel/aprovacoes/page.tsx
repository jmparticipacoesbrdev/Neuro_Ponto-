import { getApprovalsHubData } from '@/infrastructure/repositories/approvals-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { AprovacoesClient } from './aprovacoes-client';

export default async function AprovacoesPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return null;
  }

  const data = await getApprovalsHubData(activeOrg.organizationId);

  return (
    <AprovacoesClient
      organizationName={activeOrg.organizationName}
      counts={data.counts}
      branches={data.branches}
      pendingQueue={data.pendingQueue}
      unsignedTimesheets={data.unsignedTimesheets}
      recentHistory={data.recentHistory}
    />
  );
}
