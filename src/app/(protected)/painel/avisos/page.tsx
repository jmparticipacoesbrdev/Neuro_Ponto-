import { getPanelNoticesData } from '@/infrastructure/repositories/notices-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { AvisosClient } from './avisos-client';

export default async function AvisosPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return null;
  }

  const data = await getPanelNoticesData(activeOrg.organizationId);

  return (
    <AvisosClient
      notices={data.notices}
      companies={data.companies}
      branches={data.branches}
    />
  );
}
