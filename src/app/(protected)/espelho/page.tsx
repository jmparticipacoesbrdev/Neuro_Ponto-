import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfTimesheetsDashboard } from '@/infrastructure/repositories/timesheets-repository';
import { EspelhoClient } from './espelho-client';

export default async function EspelhoPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) {
    return null;
  }

  const dashboard = await getSelfTimesheetsDashboard(
    activeOrg.organizationId,
    session.userId,
  );

  if (!dashboard.employeeFound) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700">
        Seu usuario nao possui perfil de colaborador vinculado nesta organizacao.
      </div>
    );
  }

  return (
    <EspelhoClient
      bankBalanceMinutes={dashboard.bankBalanceMinutes}
      openLots={dashboard.openLots}
      timesheets={dashboard.timesheets}
    />
  );
}
