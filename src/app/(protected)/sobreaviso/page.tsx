import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfOnCallMonth } from '@/infrastructure/repositories/vacations-oncall-repository';
import { Card } from '@/components/ui';
import { SobreavisoClient } from './sobreaviso-client';

interface SobreavisoPageProps {
  searchParams: Promise<{ mes?: string }>;
}

export default async function SobreavisoPage({ searchParams }: SobreavisoPageProps) {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const params = await searchParams;
  const data = await getSelfOnCallMonth(activeOrg.organizationId, session.userId, params.mes ?? null);
  if (!data.employeeFound) {
    return (
      <Card className="p-6 text-sm text-slate-700">
        Seu usuário não possui perfil de colaborador vinculado nesta organização.
      </Card>
    );
  }

  return (
    <SobreavisoClient
      timeZone={data.timeZone}
      month={data.month}
      months={data.months}
      shifts={data.shifts}
      upcoming={data.upcoming}
      summary={
        data.summary
          ? {
              standbyMinutes: data.summary.standbyMinutes,
              standbyEquivalentPayMinutes: data.summary.standbyEquivalentPayMinutes,
              activatedWorkedMinutes: data.summary.activatedWorkedMinutes,
              activatedNightClockMinutes: data.summary.activatedNightClockMinutes,
              interjornadaViolated: data.summary.interjornadaViolated,
              interjornadaDeficitMinutes: data.summary.interjornadaDeficitMinutes,
            }
          : null
      }
      nowIso={new Date().toISOString()}
    />
  );
}
