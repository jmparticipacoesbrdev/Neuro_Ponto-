import { getTeamCalendarWeek } from '@/infrastructure/repositories/calendar-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { CalendarioClient } from './calendario-client';

interface CalendarioPageProps {
  searchParams: Promise<{ week?: string }>;
}

export default async function CalendarioPage({ searchParams }: CalendarioPageProps) {
  const params = await searchParams;
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return null;
  }

  const data = await getTeamCalendarWeek(activeOrg.organizationId, params.week);

  return (
    <CalendarioClient
      organizationName={activeOrg.organizationName}
      data={data}
    />
  );
}
