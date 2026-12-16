import 'server-only';
import { diffCalendarDays } from '../clt/timezone';
import { computeVacationCycles } from '../clt/vacations';

export interface VacationAlertEmployee {
  employeeId: string;
  employeeName: string;
  admissionDate: string;
  terminatedAt: string | null;
}

export interface VacationAlertRequest {
  employeeId: string;
  acquisitionStart: string;
  endDate: string;
  daysCount: number;
  abonoPecuniarioDays: number;
  entitledDays: number;
}

export interface VacationAlert {
  employeeId: string;
  employeeName: string;
  acquisitionStart: string;
  acquisitionEnd: string;
  concessionLimit: string;
  pendingDays: number;
  daysUntilLimit: number;
  severity: 'EXPIRED' | 'DUE_SOON';
}

const DEFAULT_ENTITLED_DAYS = 30;

/**
 * Períodos concessivos vencidos ou a vencer (CLT art. 134/137) sem férias aprovadas
 * que cubram o direito. Só contam férias (gozo + abono) concluídas até o limite
 * concessivo; dias além dele são devidos em dobro e não cobrem o período.
 */
export function computeVacationAlerts(
  employees: readonly VacationAlertEmployee[],
  approvedRequests: readonly VacationAlertRequest[],
  asOfDate: string,
  warningDays: number,
): VacationAlert[] {
  const alerts: VacationAlert[] = [];

  for (const employee of employees) {
    if (employee.terminatedAt !== null && employee.terminatedAt <= asOfDate) continue;
    if (employee.admissionDate > asOfDate) continue;

    const requests = approvedRequests.filter((r) => r.employeeId === employee.employeeId);

    for (const cycle of computeVacationCycles(employee.admissionDate, asOfDate)) {
      if (cycle.acquisitionEnd >= asOfDate) continue; // ainda em período aquisitivo

      const daysUntilLimit = diffCalendarDays(cycle.concessionLimit, asOfDate);
      if (daysUntilLimit > warningDays) continue;

      const cycleRequests = requests.filter((r) => r.acquisitionStart === cycle.acquisitionStart);
      const entitled = cycleRequests.length
        ? Math.max(...cycleRequests.map((r) => r.entitledDays))
        : DEFAULT_ENTITLED_DAYS;
      const covered = cycleRequests
        .filter((r) => r.endDate <= cycle.concessionLimit)
        .reduce((acc, r) => acc + r.daysCount + r.abonoPecuniarioDays, 0);
      const pendingDays = Math.max(0, entitled - covered);
      if (pendingDays === 0) continue;

      alerts.push({
        employeeId: employee.employeeId,
        employeeName: employee.employeeName,
        acquisitionStart: cycle.acquisitionStart,
        acquisitionEnd: cycle.acquisitionEnd,
        concessionLimit: cycle.concessionLimit,
        pendingDays,
        daysUntilLimit,
        severity: daysUntilLimit < 0 ? 'EXPIRED' : 'DUE_SOON',
      });
    }
  }

  return alerts.sort(
    (a, b) =>
      a.concessionLimit.localeCompare(b.concessionLimit) ||
      a.employeeName.localeCompare(b.employeeName, 'pt-BR'),
  );
}
