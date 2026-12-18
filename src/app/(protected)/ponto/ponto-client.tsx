'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  formatCnpj,
  formatCpf,
  formatDateTimeInTimeZone,
  formatMinutesAsHours,
  formatNsr,
} from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface PunchReceiptView {
  id: string;
  company_legal_name: string;
  company_cnpj: string;
  branch_name: string;
  branch_timezone: string;
  employee_full_name: string;
  employee_cpf: string;
  nsr: number;
  punched_at: string;
  punch_type: 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT' | null;
  source: 'WEB' | 'MOBILE' | 'TOTEM';
  geofence_mode_applied: 'STRICT' | 'AUDIT' | 'NONE';
  geofence_status: 'INSIDE' | 'OUT_OF_RANGE' | 'NO_LOCATION' | 'NOT_REQUIRED';
  distance_meters: number | null;
  integrity_hash: string;
}

interface DailySummaryView {
  status: 'OK' | 'INCOMPLETE_PUNCHES' | 'ABSENT' | 'DAY_OFF' | 'EXCUSED' | 'VACATION' | 'NOT_EMPLOYED';
  workedClockMinutes: number;
  expectedMinutes: number;
  nightClockMinutes: number;
  nightReductionMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  breakTakenMinutes: number;
  flags: string[];
}

interface PontoClientProps {
  organizationId: string;
  profile: {
    employeeId: string;
    fullName: string;
    cpf: string;
    companyLegalName: string;
    companyCnpj: string;
    branchName: string;
    branchTimezone: string;
    effectiveGeofenceMode: 'STRICT' | 'AUDIT' | 'NONE';
    geofenceRadiusMeters: number | null;
    scheduleName: string;
  };
  todayDate: string;
  initialPunches: PunchReceiptView[];
  todaySummary: DailySummaryView | null;
}

interface GeoCoords {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
}

const GEOFENCE_BADGE: Record<PunchReceiptView['geofence_status'], string> = {
  INSIDE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  OUT_OF_RANGE: 'bg-amber-50 text-amber-800 border-amber-200',
  NO_LOCATION: 'bg-slate-100 text-slate-700 border-slate-300',
  NOT_REQUIRED: 'bg-sky-50 text-sky-700 border-sky-200',
};

const PUNCH_TYPE_LABELS: Record<string, string> = {
  IN: 'Entrada',
  BREAK_OUT: 'Saida Intervalo',
  BREAK_IN: 'Retorno Intervalo',
  OUT: 'Saida',
};

export function PontoClient({
  organizationId,
  profile,
  todayDate,
  initialPunches,
  todaySummary,
}: PontoClientProps) {
  const router = useRouter();
  const [clockText, setClockText] = useState<string>('--:--:--');
  const [nowMs, setNowMs] = useState<number>(0);
  const [punchType, setPunchType] = useState<'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT' | ''>('');
  const [coords, setCoords] = useState<GeoCoords | null>(null);
  const [geoState, setGeoState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [geoError, setGeoError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryPending, setRetryPending] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<PunchReceiptView | null>(
    initialPunches[0] ?? null,
  );
  const [punches, setPunches] = useState<PunchReceiptView[]>(initialPunches);

  // Ciclo de vida rigido da idempotency_key:
  // Gera UUID ao iniciar tentativa; reutiliza exatamente o mesmo em erro de rede/timeout/5xx;
  // so descarta apos resposta definitiva do servidor (200/201 ou erro definitivo 4xx).
  const pendingIdempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setPunches(initialPunches);
  }, [initialPunches]);

  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setNowMs(now.getTime());
      setClockText(
        new Intl.DateTimeFormat('pt-BR', {
          timeZone: profile.branchTimezone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        }).format(now),
      );
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, [profile.branchTimezone]);

  const captureLocation = useCallback(async (): Promise<GeoCoords | null> => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoState('error');
      setGeoError('Geolocalizacao nao suportada neste navegador.');
      return null;
    }

    setGeoState('loading');
    setGeoError(null);

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const captured: GeoCoords = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracyMeters:
              typeof position.coords.accuracy === 'number' && position.coords.accuracy >= 0
                ? position.coords.accuracy
                : null,
          };
          setCoords(captured);
          setGeoState('ready');
          resolve(captured);
        },
        (err) => {
          setGeoState('error');
          setGeoError(err.message || 'Permissao de localizacao negada.');
          resolve(null);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 },
      );
    });
  }, []);

  useEffect(() => {
    if (profile.effectiveGeofenceMode !== 'NONE') {
      void captureLocation();
    }
  }, [captureLocation, profile.effectiveGeofenceMode]);

  async function handleRegisterPunch() {
    setSubmitting(true);
    setErrorMsg(null);

    if (!pendingIdempotencyKeyRef.current) {
      pendingIdempotencyKeyRef.current = crypto.randomUUID();
    }
    const idempotencyKey = pendingIdempotencyKeyRef.current;

    let currentCoords = coords;
    if (profile.effectiveGeofenceMode !== 'NONE' && !currentCoords) {
      currentCoords = await captureLocation();
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const response = await apiFetch('/api/punches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          idempotencyKey,
          source: 'WEB',
          punchType: punchType || null,
          organizationId,
          employeeId: profile.employeeId,
          latitude: currentCoords?.latitude ?? null,
          longitude: currentCoords?.longitude ?? null,
          accuracyMeters: currentCoords?.accuracyMeters ?? null,
          clientRecordedAt: new Date().toISOString(),
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | { receipt?: PunchReceiptView; message?: string; code?: string }
        | null;

      if (response.ok && payload?.receipt) {
        // Sucesso definitivo: limpa a chave pendente para a proxima batida
        pendingIdempotencyKeyRef.current = null;
        setRetryPending(false);
        setSelectedReceipt(payload.receipt);
        setPunches((prev) => {
          const exists = prev.some((p) => p.id === payload.receipt!.id);
          return exists ? prev : [payload.receipt!, ...prev];
        });
        router.refresh();
        return;
      }

      if (response.status >= 400 && response.status < 500) {
        // Erro definitivo de negocio/autorizacao (400/401/403/409/422/429): descarta a chave
        pendingIdempotencyKeyRef.current = null;
        setRetryPending(false);
        setErrorMsg(payload?.message ?? 'Nao foi possivel registrar o ponto.');
        return;
      }

      // Erro 5xx nao definitivo: preserva exatamente a mesma idempotency_key para retry seguro
      setRetryPending(true);
      setErrorMsg(
        'Erro temporario no servidor. Clique novamente para reenviar com a mesma chave de seguranca (sem duplicar NSR).',
      );
    } catch {
      // Erro de rede ou timeout: preserva exatamente a mesma idempotency_key para retry seguro
      setRetryPending(true);
      setErrorMsg(
        'Falha de rede ou tempo esgotado. Clique novamente para tentar de novo com a mesma chave (sem risco de batida duplicada).',
      );
    } finally {
      clearTimeout(timeoutId);
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      {/* Cabecalho e botao de registro */}
      <section className="no-print rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
              {profile.branchName} · {profile.scheduleName}
            </p>
            <h1 className="mt-1 text-xl font-bold text-slate-900">{profile.fullName}</h1>
            <p className="text-xs text-slate-500">
              {profile.companyLegalName} · CNPJ {formatCnpj(profile.companyCnpj)}
            </p>
          </div>
          <div className="text-right">
            <div className="font-mono text-3xl font-bold tracking-tight text-slate-900">
              {clockText}
            </div>
            <p className="text-xs text-slate-500">
              {todayDate} ({profile.branchTimezone})
            </p>
          </div>
        </div>

        {/* Cronometro ao vivo da jornada em andamento (Fase 5D) */}
        {(() => {
          if (punches.length === 0 || nowMs === 0) return null;
          const ordered = [...punches].sort((a, b) => a.punched_at.localeCompare(b.punched_at));
          const isOpen = ordered.length % 2 === 1;
          let totalSec = 0;
          for (let i = 0; i < ordered.length; i += 2) {
            const start = Date.parse(ordered[i]!.punched_at);
            const end = ordered[i + 1] ? Date.parse(ordered[i + 1]!.punched_at) : nowMs;
            if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
              totalSec += Math.floor((end - start) / 1000);
            }
          }
          const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
          const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
          const ss = String(totalSec % 60).padStart(2, '0');
          const expectedMin = todaySummary?.expectedMinutes ?? 0;
          const pct =
            expectedMin > 0
              ? Math.min(100, Math.round((totalSec / 60 / expectedMin) * 100))
              : 0;
          const needsBreakReminder =
            isOpen && expectedMin > 360 && ordered.length === 1 && totalSec >= 4 * 3600;

          return (
            <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/60 px-4 py-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-indigo-950">
                  {isOpen ? 'Jornada em andamento' : 'Jornada pausada / encerrada'}
                </span>
                <span className="font-mono text-sm font-bold text-indigo-900">
                  {hh}:{mm}:{ss}
                  {expectedMin > 0 ? ` / ${formatMinutesAsHours(expectedMin)}` : ''}
                </span>
              </div>
              {expectedMin > 0 ? (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-indigo-100">
                  <div
                    className="h-full bg-indigo-600 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              ) : null}
              {needsBreakReminder ? (
                <p className="text-[11px] font-medium text-amber-900">
                  Lembrete CLT (Art. 71): lembre-se de registrar seu intervalo mínimo obrigatório.
                </p>
              ) : null}
            </div>
          );
        })()}

        {/* Status GPS */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-700">
          <div>
            <span className="font-semibold">Cerca Eletronica:</span>{' '}
            <span className="font-mono">{profile.effectiveGeofenceMode}</span>
            {profile.geofenceRadiusMeters ? ` (raio ${profile.geofenceRadiusMeters}m)` : ''}
            {coords && (
              <span className="ml-2 text-emerald-700">
                · GPS pronto
                {coords.accuracyMeters !== null
                  ? ` (±${Math.round(coords.accuracyMeters)}m)`
                  : ''}
              </span>
            )}
            {geoState === 'loading' && <span className="ml-2 text-slate-500">· Obtendo GPS...</span>}
            {geoError && <span className="ml-2 text-amber-700">· {geoError}</span>}
          </div>
          {profile.effectiveGeofenceMode !== 'NONE' && (
            <button
              type="button"
              onClick={() => void captureLocation()}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
            >
              Atualizar GPS
            </button>
          )}
        </div>

        {/* Tipo informativo opcional */}
        <div className="mt-4">
          <label htmlFor="punchType" className="block text-xs font-medium text-slate-600">
            Marcacao sugerida (opcional — calculo CLT usa ordem cronologica)
          </label>
          <select
            id="punchType"
            value={punchType}
            onChange={(e) =>
              setPunchType(e.target.value as 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT' | '')
            }
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
          >
            <option value="">Automatico (sem rotulo)</option>
            <option value="IN">Entrada</option>
            <option value="BREAK_OUT">Saida Intervalo</option>
            <option value="BREAK_IN">Retorno Intervalo</option>
            <option value="OUT">Saida</option>
          </select>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {errorMsg}
          </div>
        )}

        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleRegisterPunch()}
          className="mt-5 w-full rounded-xl bg-indigo-600 px-6 py-4 text-base font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60"
        >
          {submitting
            ? 'Registrando ponto...'
            : retryPending
              ? 'Reenviar tentativa pendente'
              : 'Registrar Ponto Agora'}
        </button>
      </section>

      {/* Comprovante Portaria 671/2021 imprimivel / PDF */}
      {selectedReceipt && (
        <section className="print-only-card rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
                Comprovante de Registro de Ponto do Trabalhador (REP-P)
              </p>
              <h2 className="mt-0.5 text-lg font-bold text-slate-900">
                NSR #{formatNsr(selectedReceipt.nsr)}
              </h2>
            </div>
            <div className="no-print flex items-center gap-2">
              <a
                href={`/api/pdf/punch/${selectedReceipt.id}`}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                Baixar PDF Oficial
              </a>
              <button
                type="button"
                onClick={() => window.print()}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Imprimir
              </button>
            </div>
          </div>

          <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">Razao Social</dt>
              <dd className="font-medium text-slate-900">{selectedReceipt.company_legal_name}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">CNPJ</dt>
              <dd className="font-mono font-medium text-slate-900">
                {formatCnpj(selectedReceipt.company_cnpj)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Colaborador</dt>
              <dd className="font-medium text-slate-900">{selectedReceipt.employee_full_name}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">CPF</dt>
              <dd className="font-mono font-medium text-slate-900">
                {formatCpf(selectedReceipt.employee_cpf)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Data e Hora ({selectedReceipt.branch_timezone})</dt>
              <dd className="font-mono font-semibold text-slate-900">
                {formatDateTimeInTimeZone(
                  selectedReceipt.punched_at,
                  selectedReceipt.branch_timezone,
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Cerca Eletronica</dt>
              <dd className="mt-0.5">
                <span
                  className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${GEOFENCE_BADGE[selectedReceipt.geofence_status]}`}
                >
                  {selectedReceipt.geofence_status}
                  {selectedReceipt.distance_meters !== null
                    ? ` (${selectedReceipt.distance_meters}m)`
                    : ''}
                </span>
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-slate-500">Hash de Integridade (SHA-256)</dt>
              <dd className="mt-1 break-all rounded-lg bg-slate-50 p-2 font-mono text-xs text-slate-800">
                {selectedReceipt.integrity_hash}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {/* Resumo diario CLT (calculado no servidor) */}
      {todaySummary && (
        <section className="no-print rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Resumo CLT do Dia ({todayDate})</h2>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
              {todaySummary.status}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Trabalhado</p>
              <p className="mt-1 font-mono text-lg font-bold text-slate-900">
                {formatMinutesAsHours(todaySummary.workedClockMinutes)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Previsto</p>
              <p className="mt-1 font-mono text-lg font-bold text-slate-900">
                {formatMinutesAsHours(todaySummary.expectedMinutes)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Hora Extra</p>
              <p className="mt-1 font-mono text-lg font-bold text-emerald-700">
                {formatMinutesAsHours(todaySummary.overtimeMinutes)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Deficit</p>
              <p className="mt-1 font-mono text-lg font-bold text-rose-700">
                {formatMinutesAsHours(todaySummary.deficitMinutes)}
              </p>
            </div>
          </div>

          {todaySummary.flags.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {todaySummary.flags.map((flag) => (
                <span
                  key={flag}
                  className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800"
                >
                  {flag}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Lista de batidas do dia */}
      <section className="no-print rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Batidas de Hoje</h2>
        {punches.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nenhum registro efetuado hoje.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {punches.map((item) => (
              <li key={item.id} className="flex items-center justify-between py-3 text-sm">
                <div>
                  <span className="font-mono font-semibold text-slate-900">
                    {formatDateTimeInTimeZone(item.punched_at, item.branch_timezone)}
                  </span>
                  <span className="ml-2 text-xs text-slate-500">
                    NSR #{formatNsr(item.nsr)}
                    {item.punch_type ? ` · ${PUNCH_TYPE_LABELS[item.punch_type] ?? item.punch_type}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedReceipt(item)}
                  className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50"
                >
                  Comprovante
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
