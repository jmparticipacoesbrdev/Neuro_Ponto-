import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfVacationsAndOnCall } from '@/infrastructure/repositories/vacations-oncall-repository';
import { Card } from '@/components/ui';
import { FeriasClient } from './ferias-client';

export default async function FeriasPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const data = await getSelfVacationsAndOnCall(activeOrg.organizationId, session.userId);

  if (!data.employeeFound || !data.employeeId) {
    return (
      <Card className="p-6 text-sm text-slate-700">
        Seu usuário não possui perfil de colaborador vinculado nesta organização.
      </Card>
    );
  }

  // Data de hoje no fuso da filial ("AAAA-MM-DD").
  const todayDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: data.branchTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

  return (
    <FeriasClient
      organizationId={activeOrg.organizationId}
      employeeId={data.employeeId}
      todayDate={todayDate}
      cycles={data.cycles}
      vacations={data.vacations}
      onCallShifts={data.onCallShifts}
    />
  );
}
