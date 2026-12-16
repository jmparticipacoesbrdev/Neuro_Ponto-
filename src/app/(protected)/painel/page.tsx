import { getPanelLiveStatus } from '@/infrastructure/repositories/live-status-repository';
import { getPanelDashboard } from '@/infrastructure/repositories/punch-repository';
import Link from 'next/link';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { listKioskLockoutsForOrg } from '@/infrastructure/repositories/totem-repository';
import {
  formatCpf,
  formatDateTimeInTimeZone,
  formatMinutesAsHours,
  formatNsr,
} from '@/lib/formatters';
import { LiveStatusClient } from './live-status-client';

interface PainelPageProps {
  searchParams: Promise<{ date?: string }>;
}

const FLAG_STYLES: Record<string, string> = {
  INTRAJORNADA_VIOLATION: 'bg-rose-50 text-rose-700 border-rose-200',
  WORK_ON_REST_DAY: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  EXCESSIVE_PAIR_DURATION: 'bg-red-100 text-red-800 border-red-300',
  INCOMPLETE_PUNCHES: 'bg-amber-50 text-amber-800 border-amber-200',
  GEOFENCE_OUT_OF_RANGE: 'bg-orange-50 text-orange-800 border-orange-200',
  GEOFENCE_NO_LOCATION: 'bg-slate-100 text-slate-700 border-slate-300',
  HAS_ADJUSTMENTS: 'bg-sky-50 text-sky-700 border-sky-200',
  PUNCH_DURING_VACATION: 'bg-red-100 text-red-900 border-red-400',
  INTERJORNADA_VIOLATION: 'bg-rose-100 text-rose-900 border-rose-300',
};

export default async function PainelPage({ searchParams }: PainelPageProps) {
  const params = await searchParams;
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return null;
  }

  const [dashboard, liveStatus, lockouts] = await Promise.all([
    getPanelDashboard(activeOrg.organizationId, params.date),
    getPanelLiveStatus(activeOrg.organizationId),
    canManageDirectory(activeOrg.role)
      ? listKioskLockoutsForOrg(activeOrg.organizationId)
      : Promise.resolve([]),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
            Auditoria & Apuracao CLT
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Painel Gerencial — {activeOrg.organizationName}
          </h1>
        </div>

        <form method="GET" className="flex items-center gap-2">
          <label htmlFor="date" className="text-xs font-medium text-slate-600">
            Competencia:
          </label>
          <input
            id="date"
            name="date"
            type="date"
            defaultValue={dashboard.targetDate}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          />
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            Filtrar
          </button>
        </form>
      </div>

      {lockouts.length > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <span>
            <strong>{lockouts.length} bloqueio(s) ativo(s) no kiosk</strong> por tentativas
            inválidas de PIN/biometria: {lockouts.map((l) => l.label).join(', ')}.
          </span>
          <Link
            href="/painel/totens#bloqueios"
            className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-600"
          >
            Revisar bloqueios
          </Link>
        </div>
      )}

      {/* Equipe em tempo real */}
      <LiveStatusClient initialData={liveStatus} />

      {/* Apuracao diaria CLT por colaborador */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Apuracao Diaria CLT ({dashboard.targetDate})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Colaborador</th>
                <th className="px-4 py-3">Filial / Escala</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Trabalhado</th>
                <th className="px-4 py-3">Noturno / Red.</th>
                <th className="px-4 py-3">Extra</th>
                <th className="px-4 py-3">Deficit</th>
                <th className="px-4 py-3">Alertas / Flags</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dashboard.summaries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                    Nenhum colaborador ativo encontrado nesta organizacao.
                  </td>
                </tr>
              ) : (
                dashboard.summaries.map((item) => (
                  <tr key={item.employeeId} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{item.fullName}</div>
                      <div className="font-mono text-xs text-slate-500">{formatCpf(item.cpf)}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-slate-800">{item.branchName}</div>
                      <div className="text-xs text-slate-500">{item.scheduleName}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                        {item.calculation.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-900">
                      {formatMinutesAsHours(item.calculation.workedClockMinutes)}
                      <span className="ml-1 text-xs text-slate-400">
                        / {formatMinutesAsHours(item.calculation.expectedMinutes)}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {formatMinutesAsHours(item.calculation.nightClockMinutes)} (+
                      {item.calculation.nightReductionMinutes}m)
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-emerald-700">
                      {formatMinutesAsHours(item.calculation.overtimeMinutes)}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-rose-700">
                      {formatMinutesAsHours(item.calculation.deficitMinutes)}
                    </td>
                    <td className="px-4 py-3">
                      {item.calculation.flags.length === 0 ? (
                        <span className="text-xs text-slate-400">—</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {item.calculation.flags.map((flag) => (
                            <span
                              key={flag}
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${FLAG_STYLES[flag] ?? 'bg-slate-100 text-slate-700 border-slate-200'}`}
                            >
                              {flag}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Batidas recentes imutaveis */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Ultimas Batidas Registradas (Imutaveis)
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">NSR</th>
                <th className="px-4 py-3">Colaborador</th>
                <th className="px-4 py-3">Data / Hora</th>
                <th className="px-4 py-3">Cerca</th>
                <th className="px-4 py-3">Hash SHA-256</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dashboard.recentPunches.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    Nenhuma batida registrada ainda.
                  </td>
                </tr>
              ) : (
                dashboard.recentPunches.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                      #{formatNsr(p.nsr)}
                    </td>
                    <td className="px-4 py-3 text-slate-800">{p.employee_full_name}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {formatDateTimeInTimeZone(p.punched_at, p.branch_timezone)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {p.geofence_status}
                      {p.distance_meters !== null ? ` (${p.distance_meters}m)` : ''}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">
                      {p.integrity_hash.slice(0, 16)}…
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Tentativas bloqueadas no modo STRICT */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Auditoria de Tentativas Recusadas (Modo STRICT)
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Horario</th>
                <th className="px-4 py-3">Colaborador</th>
                <th className="px-4 py-3">Filial</th>
                <th className="px-4 py-3">Motivo</th>
                <th className="px-4 py-3">Dist. Real / Efetiva / Raio</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dashboard.rejectedAttempts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    Nenhuma tentativa bloqueada registrada.
                  </td>
                </tr>
              ) : (
                dashboard.rejectedAttempts.map((a) => (
                  <tr key={a.id}>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {formatDateTimeInTimeZone(a.attemptedAt, 'America/Sao_Paulo')}
                    </td>
                    <td className="px-4 py-3 text-slate-800">{a.employeeName}</td>
                    <td className="px-4 py-3 text-slate-700">{a.branchName}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
                        {a.reason}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {a.distanceMeters !== null
                        ? `${a.distanceMeters}m / ${a.effectiveDistanceMeters}m (±${Math.round(a.accuracyMeters ?? 0)}m) · raio ${a.geofenceRadiusMeters}m`
                        : `sem GPS · raio ${a.geofenceRadiusMeters}m`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
