import { getSelfNoticesForEmployee } from '@/infrastructure/repositories/notices-repository';
import { getSelfEmployeeDashboard } from '@/infrastructure/repositories/punch-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfTotemLgpdContext } from '@/infrastructure/repositories/totem-repository';
import { SelfAdjustmentsClient } from './adjustments-client';
import { SelfNoticesClient } from './notices-client';
import { PontoClient } from './ponto-client';
import { TotemLgpdClient } from './totem-lgpd-client';

export default async function PontoPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        Nenhuma organização ativa vinculada a este usuário.
      </div>
    );
  }

  const dashboard = await getSelfEmployeeDashboard(
    activeOrg.organizationId,
    session.userId,
  );

  if (!dashboard.profile) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700">
        <h1 className="text-lg font-semibold text-slate-900">Perfil de colaborador não vinculado</h1>
        <p className="mt-1">
          Seu usuário possui acesso administrativo ({activeOrg.role}), mas não possui um vínculo
          ativo na tabela de colaboradores para registrar ponto proprio.
        </p>
      </div>
    );
  }

  const [totemLgpd, notices] = await Promise.all([
    getSelfTotemLgpdContext(activeOrg.organizationId, dashboard.profile.employeeId),
    getSelfNoticesForEmployee(activeOrg.organizationId, dashboard.profile.employeeId),
  ]);

  return (
    <div className="space-y-6">
      <SelfNoticesClient notices={notices} />

      <PontoClient
        organizationId={activeOrg.organizationId}
        profile={{
          employeeId: dashboard.profile.employeeId,
          fullName: dashboard.profile.fullName,
          cpf: dashboard.profile.cpf,
          companyLegalName: dashboard.profile.companyLegalName,
          companyCnpj: dashboard.profile.companyCnpj,
          branchName: dashboard.profile.branchName,
          branchTimezone: dashboard.profile.branchTimezone,
          effectiveGeofenceMode: dashboard.profile.effectiveGeofenceMode,
          geofenceRadiusMeters: dashboard.profile.geofenceRadiusMeters,
          scheduleName: dashboard.profile.scheduleName,
        }}
        todayDate={dashboard.todayDate}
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
      />

      <div className="mx-auto max-w-2xl">
        <TotemLgpdClient
          employeeId={totemLgpd.employeeId}
          consentStatus={totemLgpd.consentStatus}
          grantedAt={totemLgpd.grantedAt}
          revokedAt={totemLgpd.revokedAt}
          termVersion={totemLgpd.termVersion}
          termText={totemLgpd.termText}
        />
      </div>

      <div className="mx-auto max-w-2xl">
        <SelfAdjustmentsClient
          organizationId={activeOrg.organizationId}
          employeeId={dashboard.profile.employeeId}
          todayDate={dashboard.todayDate}
          todayPunches={dashboard.todayPunches}
          adjustments={dashboard.adjustments}
        />
      </div>
    </div>
  );
}
