import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfTimesheetsDashboard } from '@/infrastructure/repositories/timesheets-repository';
import { Card } from '@/components/ui';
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
      <Card className="p-6 text-sm text-slate-700">
        Seu usuário não possui perfil de colaborador vinculado nesta organização.
      </Card>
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
