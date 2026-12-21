import { PageHeader } from '@/components/ui';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getPanelVacationsAndOnCall } from '@/infrastructure/repositories/vacations-oncall-repository';
import { FeriasSobreavisoClient } from './ferias-sobreaviso-client';

export default async function FeriasSobreavisoPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const data = await getPanelVacationsAndOnCall(activeOrg.organizationId);

  return (
    <div className="space-y-6">
      <PageHeader
        title={<>Gestão de férias e sobreaviso</>}
        subtitle={<>CLT Art. 130/134/143 · Art. 244 §2º · Art. 66</>}
      />

      <FeriasSobreavisoClient
        vacations={data.vacations}
        onCallShifts={data.onCallShifts}
        employees={data.employees}
        currentUserId={session.userId}
        currentRole={activeOrg.role}
      />
    </div>
  );
}
