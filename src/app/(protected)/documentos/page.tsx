import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfDocuments } from '@/infrastructure/repositories/self-profile-repository';
import { Card } from '@/components/ui';
import { DocumentosClient } from './documentos-client';

export default async function DocumentosPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const docs = await getSelfDocuments(activeOrg.organizationId, session.userId);
  if (!docs.employeeFound) {
    return (
      <Card className="p-6 text-sm text-slate-700">
        Seu usuário não possui perfil de colaborador vinculado nesta organização.
      </Card>
    );
  }

  return (
    <DocumentosClient
      timeZone={docs.timeZone}
      timesheets={docs.timesheets}
      punches={docs.punches}
      punchesTotal={docs.punchesTotal}
    />
  );
}
