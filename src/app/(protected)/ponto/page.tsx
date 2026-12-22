import { getSelfNoticesForEmployee } from '@/infrastructure/repositories/notices-repository';
import { getSelfEmployeeDashboard } from '@/infrastructure/repositories/punch-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfVacationsAndOnCall } from '@/infrastructure/repositories/vacations-oncall-repository';
import { ADJUSTMENT_TYPE_LABELS, formatShortDate } from '@/lib/request-labels';
import { buildUpcomingEvents } from '@/lib/self-events';
import Link from 'next/link';
import { Card } from '@/components/ui';
import { SelfAdjustmentsClient } from './adjustments-client';
import { SelfNoticesClient } from './notices-client';
import { PontoClient, type RecentRequestView } from './ponto-client';
import { TotemQrClient } from './totem-qr-client';

export default async function PontoPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return (
      <Card className="p-6 text-sm text-amber-900">Nenhuma organização ativa vinculada a este usuário.</Card>
    );
  }

  const dashboard = await getSelfEmployeeDashboard(activeOrg.organizationId, session.userId);

  if (!dashboard.profile) {
    return (
      <Card className="p-6 text-sm text-slate-700">
        <h1 className="ui-page-title">Perfil de colaborador não vinculado</h1>
        <p className="ui-page-description">
          Seu usuário possui acesso administrativo ({activeOrg.role}), mas não possui um vínculo ativo
          na tabela de colaboradores para registrar ponto próprio.
        </p>
      </Card>
    );
  }

  const profile = dashboard.profile;
  const [notices, vacOnCall] = await Promise.all([
    getSelfNoticesForEmployee(activeOrg.organizationId, profile.employeeId),
    getSelfVacationsAndOnCall(activeOrg.organizationId, session.userId),
  ]);

  const today = dashboard.todayDate;
  const nowMs = Date.now();

  const upcomingEvents = buildUpcomingEvents(vacOnCall, today, nowMs);

  // Solicitações recentes: ajustes e férias, das mais novas para as mais antigas.
  const recentRequests: Array<RecentRequestView & { at: string }> = [
    ...dashboard.adjustments.map((a) => ({
      id: `adj-${a.id}`,
      kind: 'ADJUSTMENT' as const,
      title: ADJUSTMENT_TYPE_LABELS[a.adjustmentType],
      detail: formatShortDate(a.shiftDate),
      status: a.status,
      at: a.requestedAt ?? a.shiftDate,
    })),
    ...vacOnCall.vacations.map((v) => ({
      id: `vac-${v.id}`,
      kind: 'VACATION' as const,
      title: 'Férias',
      detail: `${formatShortDate(v.startDate)} a ${formatShortDate(v.endDate)}`,
      status: v.status,
      at: v.requestedAt ?? v.startDate,
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 4);

  return (
    <div className="flex flex-col gap-4 lg:gap-6">
      {notices.length > 0 ? (
        // No celular o relógio vem primeiro, a não ser que haja aviso esperando confirmação.
        <div className={notices.some((n) => n.requiresAck && !n.acknowledged) ? '' : 'max-lg:order-last'}>
          <SelfNoticesClient notices={notices} />
        </div>
      ) : null}

      <PontoClient
        organizationId={activeOrg.organizationId}
        profile={{
          employeeId: profile.employeeId,
          fullName: profile.fullName,
          cpf: profile.cpf,
          companyLegalName: profile.companyLegalName,
          companyCnpj: profile.companyCnpj,
          branchName: profile.branchName,
          branchTimezone: profile.branchTimezone,
          effectiveGeofenceMode: profile.effectiveGeofenceMode,
          verificationMethods: profile.verificationMethods,
          geofenceRadiusMeters: profile.geofenceRadiusMeters,
          scheduleName: profile.scheduleName,
          entryTime: profile.schedule.entryTime ? profile.schedule.entryTime.slice(0, 5) : null,
          exitTime: profile.schedule.exitTime ? profile.schedule.exitTime.slice(0, 5) : null,
          dailyExpectedMinutes: profile.schedule.dailyExpectedMinutes,
          breakMinutes: profile.schedule.breakMinutes,
        }}
        todayDate={today}
        initialPunches={dashboard.todayPunches}
        todaySummary={
          dashboard.todayCalculation
            ? {
                status: dashboard.todayCalculation.status,
                workedClockMinutes: dashboard.todayCalculation.workedClockMinutes,
                expectedMinutes: dashboard.todayCalculation.expectedMinutes,
                nightClockMinutes: dashboard.todayCalculation.nightClockMinutes,
                nightReductionMinutes: dashboard.todayCalculation.nightReductionMinutes,
                overtimeMinutes: dashboard.todayCalculation.overtimeMinutes,
                deficitMinutes: dashboard.todayCalculation.deficitMinutes,
                breakTakenMinutes: dashboard.todayCalculation.breakTakenMinutes,
                flags: dashboard.todayCalculation.flags,
              }
            : null
        }
        upcomingEvents={upcomingEvents}
        recentRequests={recentRequests}
      />

      <div className="grid grid-cols-1 gap-4 lg:gap-6 xl:grid-cols-2">
        <SelfAdjustmentsClient
          organizationId={activeOrg.organizationId}
          employeeId={profile.employeeId}
          todayDate={dashboard.shiftDate}
          timeZone={profile.branchTimezone}
          todayPunches={dashboard.todayPunches}
          adjustments={dashboard.adjustments}
        />
        <div className="space-y-6">
          <TotemQrClient />
          <p className="no-print text-sm text-slate-600">
            Consentimento de biometria e PIN do quiosque ficam em{' '}
            <Link href="/perfil" className="font-semibold text-blue-700 hover:underline">
              Meu perfil
            </Link>
            .
          </p>
        </div>
      </div>
    </div>
  );
}
