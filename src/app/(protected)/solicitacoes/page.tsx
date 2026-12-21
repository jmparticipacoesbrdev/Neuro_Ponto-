import { listEmployeeAdjustments } from '@/infrastructure/repositories/adjustments-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfVacationsAndOnCall } from '@/infrastructure/repositories/vacations-oncall-repository';
import { Card } from '@/components/ui';
import { SolicitacoesClient, type RequestRow } from './solicitacoes-client';

export default async function SolicitacoesPage() {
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

  const adjustments = await listEmployeeAdjustments(data.employeeId, 200);
  const todayDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: data.branchTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

  const rows: RequestRow[] = [
    ...adjustments.map((a) => ({
      id: a.id,
      source: 'ADJUSTMENT' as const,
      kind:
        a.adjustmentType === 'EXCUSED_ABSENCE'
          ? a.absenceCategory === 'MEDICAL_CERTIFICATE'
            ? ('CERTIFICATE' as const)
            : ('EXCUSE' as const)
          : a.adjustmentType === 'INCLUDE_PUNCH'
            ? ('INCLUDE' as const)
            : ('DISREGARD' as const),
      referenceStart: a.shiftDate,
      referenceEnd: null,
      requestedAt: a.requestedAt,
      status: a.status,
      reason: a.reason,
      reviewNote: a.reviewNote,
      extra:
        a.adjustmentType === 'INCLUDE_PUNCH' && a.requestedPunchedAt
          ? `Horário pedido: ${new Intl.DateTimeFormat('pt-BR', {
              timeZone: data.branchTimezone,
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            }).format(new Date(a.requestedPunchedAt))}`
          : a.adjustmentType === 'EXCUSED_ABSENCE'
            ? a.excusedMinutes
              ? `${a.excusedMinutes} minutos abonados`
              : 'Dia inteiro'
            : null,
    })),
    ...data.vacations.map((v) => ({
      id: v.id,
      source: 'VACATION' as const,
      kind: 'VACATION' as const,
      referenceStart: v.startDate,
      referenceEnd: v.endDate,
      requestedAt: v.requestedAt ?? `${v.startDate}T00:00:00Z`,
      status: v.status,
      reason: null,
      reviewNote: v.reviewNote,
      extra: `${v.daysCount} dias${v.abonoPecuniarioDays > 0 ? ` + ${v.abonoPecuniarioDays} vendidos` : ''}`,
    })),
  ].sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));

  return (
    <SolicitacoesClient
      organizationId={activeOrg.organizationId}
      employeeId={data.employeeId}
      todayDate={todayDate}
      timeZone={data.branchTimezone}
      rows={rows}
    />
  );
}
