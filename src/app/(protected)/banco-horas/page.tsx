import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfTimesheetsDashboard } from '@/infrastructure/repositories/timesheets-repository';
import { Card } from '@/components/ui';
import { BancoHorasClient } from './banco-client';

export default async function BancoHorasPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const dashboard = await getSelfTimesheetsDashboard(activeOrg.organizationId, session.userId);
  if (!dashboard.employeeFound) {
    return (
      <Card className="p-6 text-sm text-slate-700">
        Seu usuário não possui perfil de colaborador vinculado nesta organização.
      </Card>
    );
  }

  const timeZone = dashboard.timesheets[0]?.snapshot.branchTimezone ?? 'America/Sao_Paulo';
  const currentMonth = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' })
    .format(new Date())
    .slice(0, 7);

  return (
    <BancoHorasClient
      timeZone={timeZone}
      currentMonth={currentMonth}
      balanceMinutes={dashboard.bankBalanceMinutes}
      policy={(dashboard.timesheets[0]?.timeBankPolicyApplied ?? 'NONE') as 'NONE' | 'BANK_6M' | 'BANK_12M'}
      openLots={dashboard.openLots}
      entries={dashboard.entries.map((e, i) => ({
        id: e.id ?? `entry-${i}`,
        entryType: e.entryType,
        minutes: e.minutes,
        referenceMonth: e.referenceMonth,
        expiresAt: e.expiresAt ?? null,
        createdAt: e.createdAt ?? '',
        note: e.note ?? null,
      }))}
      months={dashboard.timesheets.map((t) => ({
        referenceMonth: t.referenceMonth,
        totals: {
          overtime50Minutes: Number(t.totals.overtime50Minutes ?? 0),
          overtime100Minutes: Number(t.totals.overtime100Minutes ?? 0),
          payrollOvertime50Minutes: Number(t.totals.payrollOvertime50Minutes ?? 0),
          payrollOvertime100Minutes: Number(t.totals.payrollOvertime100Minutes ?? 0),
          deficitMinutes: Number(t.totals.deficitMinutes ?? 0),
        },
        days: (t.snapshot.days ?? [])
          .filter((d) => d.overtimeMinutes > 0 || d.deficitMinutes > 0)
          .map((d) => ({
            shiftDate: d.shiftDate,
            status: d.status,
            overtimeMinutes: d.overtimeMinutes,
            deficitMinutes: d.deficitMinutes,
          })),
      }))}
    />
  );
}
