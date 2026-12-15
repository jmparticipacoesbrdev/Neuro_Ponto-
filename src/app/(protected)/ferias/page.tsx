import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfVacationsAndOnCall } from '@/infrastructure/repositories/vacations-oncall-repository';
import { FeriasClient } from './ferias-client';

export default async function FeriasPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const data = await getSelfVacationsAndOnCall(
    activeOrg.organizationId,
    session.userId,
  );

  if (!data.employeeFound || !data.employeeId) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700">
        Seu usuario nao possui perfil de colaborador vinculado nesta organizacao.
      </div>
    );
  }

  return (
    <FeriasClient
      organizationId={activeOrg.organizationId}
      employeeId={data.employeeId}
      cycles={data.cycles}
      vacations={data.vacations}
      onCallShifts={data.onCallShifts}
      onCallSummary={data.onCallSummary}
    />
  );
}
