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
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
          CLT Art. 130/134/143 · Art. 244 §2º · Art. 66
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          Gestao de Ferias e Sobreaviso
        </h1>
      </div>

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
