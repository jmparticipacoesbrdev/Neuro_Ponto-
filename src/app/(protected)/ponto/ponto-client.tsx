'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isNativeApp, useNativeApp } from '@/components/use-native-app';
import { useRouter } from 'next/navigation';
import {
  formatCnpj,
  formatCpf,
  formatDateTimeInTimeZone,
  formatMinutesAsHours,
  formatNsr,
} from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';
import {
  ADJUSTMENT_ANCHOR,
  FLAG_LABELS,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_TONES,
  type RequestStatus,
} from '@/lib/request-labels';
import {
  IconAlert,
  IconBriefcase,
  IconCalendar,
  IconCheck,
  IconCheckCircle,
  IconChevronRight,
  IconClock,
  IconCoffee,
  IconDownload,
  IconEnter,
  IconFileText,
  IconFingerprint,
  IconMapPin,
  IconPalm,
  IconPrinter,
  IconQr,
  IconScale,
  IconShield,
  IconTimer,
  IconWifi,
} from '@/components/icons';
import { Card, CardHeader, IconTile, Pill, StatCard, buttonOutlineBlue, inputClass } from '@/components/ui';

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
  location_verification?: 'GPS' | 'NETWORK' | 'QR' | 'NOT_REQUIRED' | 'UNVERIFIED' | null;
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

export interface UpcomingEventView {
  id: string;
  kind: 'VACATION' | 'ON_CALL';
  title: string;
  detail: string;
  day: string; // "21"
  month: string; // "dez"
}

export interface RecentRequestView {
  id: string;
  kind: 'ADJUSTMENT' | 'VACATION';
  title: string;
  detail: string;
  status: RequestStatus;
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
    verificationMethods: Array<'GPS' | 'NETWORK' | 'QR'>;
    geofenceRadiusMeters: number | null;
    scheduleName: string;
    entryTime: string | null;
    exitTime: string | null;
    dailyExpectedMinutes: number;
    breakMinutes: number;
  };
  todayDate: string;
  initialPunches: PunchReceiptView[];
  todaySummary: DailySummaryView | null;
  upcomingEvents: UpcomingEventView[];
  recentRequests: RecentRequestView[];
}

interface GeoCoords {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
}

type PunchKind = 'IN' | 'BREAK_OUT' | 'BREAK_IN' | 'OUT';

const METHOD_LABELS: Record<'GPS' | 'NETWORK' | 'QR', string> = {
  GPS: 'GPS',
  NETWORK: 'rede da empresa',
  QR: 'QR Code do totem',
};

const VERIFICATION_LABELS: Record<NonNullable<PunchReceiptView['location_verification']>, string> = {
  GPS: 'Comprovado por GPS',
  NETWORK: 'Comprovado pela rede da empresa',
  QR: 'Comprovado pelo QR do totem',
  NOT_REQUIRED: 'Comprovação dispensada',
  UNVERIFIED: 'Local não comprovado',
};

const GEOFENCE_LABELS: Record<PunchReceiptView['geofence_status'], string> = {
  INSIDE: 'Dentro da área',
  OUT_OF_RANGE: 'Fora da área',
  NO_LOCATION: 'Sem localização',
  NOT_REQUIRED: 'Não exigida',
};

const GEOFENCE_TONES = {
  INSIDE: 'green',
  OUT_OF_RANGE: 'amber',
  NO_LOCATION: 'slate',
  NOT_REQUIRED: 'blue',
} as const;

const STEP_LABELS: Record<PunchKind, string> = {
  IN: 'Entrada',
  BREAK_OUT: 'Saída para intervalo',
  BREAK_IN: 'Retorno do intervalo',
  OUT: 'Saída',
};

const SUMMARY_STATUS_LABELS: Record<DailySummaryView['status'], string> = {
  OK: 'Jornada completa',
  INCOMPLETE_PUNCHES: 'Marcações em aberto',
  ABSENT: 'Ausência',
  DAY_OFF: 'Folga',
  EXCUSED: 'Abonado',
  VACATION: 'Férias',
  NOT_EMPLOYED: 'Fora do contrato',
};

function hhmm(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

function firstNameOf(full: string): string {
  return full.trim().split(/\s+/)[0] ?? full;
}

function greetingFor(hour: number): string {
  if (hour < 12) return 'Bom dia';
  if (hour < 18) return 'Boa tarde';
  return 'Boa noite';
}

/** Etiqueta no computador; caixa larga, com a segunda linha, no celular. */
function LocationStatus({
  tone,
  icon,
  text,
  children,
}: {
  tone: 'green' | 'amber' | 'blue' | 'slate';
  icon: React.ReactNode;
  text: string;
  children?: React.ReactNode;
}) {
  const tones = {
    green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    amber: 'bg-amber-50 text-amber-800 ring-amber-200',
    blue: 'bg-blue-50 text-blue-700 ring-blue-200',
    slate: 'bg-slate-100 text-slate-600 ring-slate-200',
  } as const;
  return (
    <div
      className={`flex items-center gap-2.5 rounded-2xl px-3 py-3.5 text-sm font-semibold ring-1 ring-inset max-lg:w-full lg:gap-1 lg:rounded-full lg:px-2.5 lg:py-1 lg:text-xs ${tones[tone]}`}
    >
      <span className="max-lg:[&>svg]:size-7">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="max-lg:text-[0.9375rem] max-lg:text-slate-900">{text}</span>
        {children ? <span className="block text-sm font-normal text-slate-600 lg:hidden">{children}</span> : null}
      </span>
      {tone === 'green' ? <IconCheckCircle size={24} className="shrink-0 lg:hidden" /> : null}
    </div>
  );
}

function ExpectedTime({ value }: { value: string | undefined }) {
  return value ? (
    <span className="tabular-nums text-slate-900">
      {value} <span className="text-xs text-slate-600">prevista</span>
    </span>
  ) : (
    <span className="text-sm text-slate-600">sem hora fixa</span>
  );
}

export function PontoClient({
  organizationId,
  profile,
  todayDate,
  initialPunches,
  todaySummary,
  upcomingEvents,
  recentRequests,
}: PontoClientProps) {
  const router = useRouter();
  const [clock, setClock] = useState<{ hm: string; ss: string; dateLabel: string; hour: number } | null>(null);
  const [nowMs, setNowMs] = useState<number>(0);
  const [punchType, setPunchType] = useState<PunchKind | ''>('');
  const [coords, setCoords] = useState<GeoCoords | null>(null);
  const [geoState, setGeoState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [geoError, setGeoError] = useState<string | null>(null);

  const nativeApp = useNativeApp();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [retryPending, setRetryPending] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<PunchReceiptView | null>(null);
  const [punches, setPunches] = useState<PunchReceiptView[]>(initialPunches);

  // Ciclo de vida rígido da idempotency_key:
  // gera UUID ao iniciar a tentativa; reutiliza exatamente o mesmo em erro de rede/timeout/5xx;
  // só descarta após resposta definitiva do servidor (200/201 ou erro definitivo 4xx).
  const pendingIdempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setPunches(initialPunches);
  }, [initialPunches]);

  useEffect(() => {
    const tz = profile.branchTimezone;
    const timeFmt = new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const dateFmt = new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    const updateClock = () => {
      const now = new Date();
      const [h = '00', m = '00', s = '00'] = timeFmt.format(now).split(':');
      setNowMs(now.getTime());
      setClock({ hm: `${h}:${m}`, ss: s, dateLabel: dateFmt.format(now), hour: Number(h) });
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, [profile.branchTimezone]);

  const captureLocation = useCallback(async (): Promise<GeoCoords | null> => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoState('error');
      setGeoError('Geolocalização não suportada neste navegador.');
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
          setCoords(null);
          setGeoState('error');
          setGeoError(err.message || 'Permissão de localização negada.');
          resolve(null);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 },
      );
    });
  }, []);

  // GPS só é pedido quando é um dos métodos aceitos (LGPD: sem coleta desnecessária).
  const usesGps = profile.verificationMethods.includes('GPS');

  useEffect(() => {
    if (usesGps) {
      void captureLocation();
    }
  }, [captureLocation, usesGps]);

  async function handleRegisterPunch() {
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!pendingIdempotencyKeyRef.current) {
      pendingIdempotencyKeyRef.current = crypto.randomUUID();
    }
    const idempotencyKey = pendingIdempotencyKeyRef.current;

    // Sempre a posição de agora: a da abertura da tela pode ser de outro lugar.
    const currentCoords = usesGps ? await captureLocation() : null;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const response = await apiFetch('/api/punches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          idempotencyKey,
          source: isNativeApp() ? 'MOBILE' : 'WEB',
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
        // Sucesso definitivo: limpa a chave pendente para a próxima batida
        pendingIdempotencyKeyRef.current = null;
        setRetryPending(false);
        setPunchType('');
        setSelectedReceipt(payload.receipt);
        setSuccessMsg(
          `Ponto registrado às ${hhmm(payload.receipt.punched_at, payload.receipt.branch_timezone)} · NSR ${formatNsr(payload.receipt.nsr)}`,
        );
        setPunches((prev) => {
          const exists = prev.some((p) => p.id === payload.receipt!.id);
          return exists ? prev : [payload.receipt!, ...prev];
        });
        router.refresh();
        return;
      }

      if (response.status >= 400 && response.status < 500) {
        // Erro definitivo de negócio/autorização (400/401/403/409/422/429): descarta a chave
        pendingIdempotencyKeyRef.current = null;
        setRetryPending(false);
        setErrorMsg(payload?.message ?? 'Não foi possível registrar o ponto.');
        return;
      }

      // Erro 5xx não definitivo: preserva exatamente a mesma idempotency_key para retry seguro
      setRetryPending(true);
      setErrorMsg(
        'Erro temporário no servidor. Toque novamente para reenviar com a mesma chave de segurança (sem duplicar o registro).',
      );
    } catch {
      // Erro de rede ou timeout: preserva exatamente a mesma idempotency_key para retry seguro
      setRetryPending(true);
      setErrorMsg(
        'Falha de rede ou tempo esgotado. Toque novamente para tentar com a mesma chave (sem risco de batida duplicada).',
      );
    } finally {
      clearTimeout(timeoutId);
      setSubmitting(false);
    }
  }

  // ----- Derivados da jornada de hoje -----
  const ordered = [...punches].sort((a, b) => a.punched_at.localeCompare(b.punched_at));
  const isOpen = ordered.length % 2 === 1;
  let liveWorkedSec = 0;
  for (let i = 0; i < ordered.length; i += 2) {
    const start = Date.parse(ordered[i]!.punched_at);
    const end = ordered[i + 1] ? Date.parse(ordered[i + 1]!.punched_at) : nowMs || start;
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      liveWorkedSec += Math.floor((end - start) / 1000);
    }
  }
  const expectedMin = todaySummary?.expectedMinutes ?? profile.dailyExpectedMinutes;
  // Jornada aberta: soma ao vivo; encerrada: o número do cálculo CLT do servidor.
  const workedMin = isOpen || !todaySummary ? Math.floor(liveWorkedSec / 60) : todaySummary.workedClockMinutes;
  const balanceMin = workedMin - expectedMin;
  const progressPct = expectedMin > 0 ? Math.min(100, Math.round((liveWorkedSec / 60 / expectedMin) * 100)) : 0;
  const needsBreakReminder = isOpen && expectedMin > 360 && ordered.length === 1 && liveWorkedSec >= 4 * 3600;

  const stepKinds: PunchKind[] = profile.breakMinutes > 0 ? ['IN', 'BREAK_OUT', 'BREAK_IN', 'OUT'] : ['IN', 'OUT'];
  const extraPunches = ordered.slice(stepKinds.length);
  const nextKind: PunchKind | null =
    ordered.length < stepKinds.length ? stepKinds[ordered.length]! : isOpen ? 'OUT' : 'IN';

  const timer = (() => {
    const hh = String(Math.floor(liveWorkedSec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((liveWorkedSec % 3600) / 60)).padStart(2, '0');
    const ss = String(liveWorkedSec % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  })();

  // ----- Situação da comprovação de local -----
  const locationChip = (() => {
    if (profile.verificationMethods.length === 0) {
      return { tone: 'blue' as const, icon: <IconShield size={16} />, text: 'Comprovação de local dispensada' };
    }
    if (usesGps) {
      if (geoState === 'ready' && coords) {
        return {
          tone: 'green' as const,
          icon: <IconMapPin size={16} />,
          text: `Localização disponível${coords.accuracyMeters !== null ? ` (±${Math.round(coords.accuracyMeters)} m)` : ''}`,
        };
      }
      if (geoState === 'loading') {
        return { tone: 'slate' as const, icon: <IconMapPin size={16} />, text: 'Obtendo localização...' };
      }
      if (geoState === 'error') {
        const alt = profile.verificationMethods.filter((m) => m !== 'GPS');
        return {
          tone: 'amber' as const,
          icon: <IconAlert size={16} />,
          text: alt.length > 0
            ? `Localização indisponível · use a ${alt.map((m) => METHOD_LABELS[m]).join(' ou ')}`
            : 'Localização indisponível',
        };
      }
      return { tone: 'slate' as const, icon: <IconMapPin size={16} />, text: 'Localização pendente' };
    }
    if (profile.verificationMethods.includes('NETWORK')) {
      return { tone: 'blue' as const, icon: <IconWifi size={16} />, text: 'Comprovação pela rede da empresa' };
    }
    return { tone: 'blue' as const, icon: <IconQr size={16} />, text: 'Registre pelo QR Code do totem' };
  })();

  // Só há horário previsto para a entrada e a saída da escala; o retorno é calculado
  // depois que o intervalo começa.
  const breakOut = ordered[1];
  const expectedAt: Partial<Record<PunchKind, string>> = {
    ...(profile.entryTime ? { IN: profile.entryTime } : {}),
    ...(profile.exitTime ? { OUT: profile.exitTime } : {}),
    ...(breakOut && stepKinds.length === 4
      ? {
          BREAK_IN: hhmm(
            new Date(Date.parse(breakOut.punched_at) + profile.breakMinutes * 60000).toISOString(),
            profile.branchTimezone,
          ),
        }
      : {}),
  };
  const upcomingSteps = stepKinds.slice(ordered.length + 1);

  function showReceipt(punch: PunchReceiptView) {
    setSelectedReceipt(punch);
    requestAnimationFrame(() =>
      document.getElementById('comprovante-titulo')?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
    );
  }

  const firstName = firstNameOf(profile.fullName);
  const journeyLabel =
    profile.entryTime && profile.exitTime ? `${profile.entryTime} às ${profile.exitTime}` : 'Horário flexível';

  return (
    <div className="space-y-4 lg:space-y-6">
      <div className="grid grid-cols-1 gap-4 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* Coluna principal */}
        <div className="min-w-0 space-y-4 lg:space-y-6">
          <Card className="no-print overflow-hidden">
            <div className="grid grid-cols-1 gap-4 p-4 lg:gap-8 lg:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]">
              <div className="min-w-0">
                <h1 className="ui-page-title max-lg:hidden">
                  {clock ? `${greetingFor(clock.hour)}, ` : 'Olá, '}
                  <span className="text-blue-600">{firstName}</span>
                </h1>
                <p className="ui-page-description max-lg:hidden">Registre sua marcação de forma rápida e segura.</p>

                <IconClock size={40} className="mx-auto mt-1 text-blue-700 lg:hidden" />
                <div className="mt-2 flex items-end max-lg:justify-center max-lg:text-[clamp(2.75rem,15vw,4rem)] max-lg:leading-none max-lg:font-extrabold max-lg:tracking-tight lg:mt-6 lg:gap-2">
                  <span className="text-slate-900 tabular-nums lg:font-mono lg:text-7xl lg:font-extrabold lg:tracking-tight">
                    {clock?.hm ?? '--:--'}
                  </span>
                  <span className="tabular-nums max-lg:text-slate-900 lg:mb-2 lg:font-mono lg:text-2xl lg:font-bold lg:text-slate-500">
                    <span className="lg:hidden">:</span>
                    {clock?.ss ?? '--'}
                  </span>
                </div>
                <p className="mt-1 text-sm font-medium text-slate-600 first-letter:uppercase max-lg:mt-2 max-lg:text-center">
                  {clock?.dateLabel ?? todayDate}
                </p>

                <div className="mt-5 flex flex-wrap items-center gap-2 max-lg:justify-center">
                  <LocationStatus tone={locationChip.tone} icon={locationChip.icon} text={locationChip.text}>
                    {usesGps && geoState === 'ready' ? 'A área da filial é conferida ao registrar.' : null}
                  </LocationStatus>
                  {usesGps && geoState !== 'loading' ? (
                    <button
                      type="button"
                      onClick={() => void captureLocation()}
                      className="text-xs font-semibold text-blue-700 hover:underline max-lg:min-h-8"
                    >
                      Atualizar localização
                    </button>
                  ) : null}
                </div>
                {geoError ? <p className="mt-1.5 text-xs max-lg:text-center text-amber-700">{geoError}</p> : null}
              </div>

              <div className="flex flex-col justify-between gap-5">
                <div className="flex items-start gap-3 rounded-2xl bg-slate-50 p-4 max-lg:hidden">
                  <IconTile>
                    <IconBriefcase />
                  </IconTile>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-500">Sua jornada</p>
                    <p className="text-lg font-bold text-slate-900">{journeyLabel}</p>
                    <p className="text-xs text-slate-500">
                      Carga diária {formatMinutesAsHours(profile.dailyExpectedMinutes)}
                      {profile.breakMinutes > 0 ? ` · intervalo ${profile.breakMinutes} min` : ''}
                    </p>
                    <p className="mt-1 truncate text-xs text-slate-500">
                      {profile.branchName} · {profile.scheduleName}
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleRegisterPunch()}
                    className="flex w-full items-center justify-center gap-3 rounded-2xl bg-blue-700 px-6 py-4 text-lg font-bold text-white shadow-lg shadow-blue-600/30 transition hover:bg-blue-800 active:scale-[0.99] disabled:cursor-wait disabled:opacity-70"
                  >
                    <IconFingerprint size={30} />
                    {submitting
                      ? 'Registrando...'
                      : retryPending
                        ? 'Reenviar tentativa'
                        : 'Registrar ponto'}
                  </button>
                  <div className="grid gap-1.5 text-sm text-slate-600">
                    <label htmlFor="punchType" className="font-medium">
                      Tipo (opcional)
                    </label>
                    <select
                      id="punchType"
                      value={punchType}
                      onChange={(e) => setPunchType(e.target.value as PunchKind | '')}
                      aria-describedby={nextKind && !punchType ? 'next-punch-kind' : undefined}
                      className={`${inputClass} min-w-0`}
                    >
                      <option value="">Automático</option>
                      <option value="IN">Entrada</option>
                      <option value="BREAK_OUT">Saída para intervalo</option>
                      <option value="BREAK_IN">Retorno do intervalo</option>
                      <option value="OUT">Saída</option>
                    </select>
                    {nextKind && !punchType ? (
                      <p id="next-punch-kind" className="text-xs">Próxima marcação: {STEP_LABELS[nextKind]}</p>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>

            {errorMsg ? (
              <div role="alert" className="flex items-start gap-2 border-t border-rose-100 bg-rose-50 px-6 py-3 text-sm text-rose-800 sm:px-8">
                <IconAlert size={18} className="mt-0.5 shrink-0" />
                {errorMsg}
              </div>
            ) : null}
            {successMsg ? (
              <div role="status" className="flex items-center gap-2 border-t border-emerald-100 bg-emerald-50 px-6 py-3 text-sm font-medium text-emerald-800 sm:px-8">
                <IconCheck size={18} className="shrink-0" />
                {successMsg}
              </div>
            ) : null}

            {ordered.length > 0 && expectedMin > 0 ? (
              <div className="border-t border-slate-100 px-6 py-4 sm:px-8">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-semibold text-slate-700">
                    {isOpen ? 'Jornada em andamento' : 'Jornada pausada ou encerrada'}
                  </span>
                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                    {timer} <span className="font-normal text-slate-500">/ {formatMinutesAsHours(expectedMin)}</span>
                  </span>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-blue-50">
                  <div className="h-full rounded-full bg-blue-600 transition-all" style={{ width: `${progressPct}%` }} />
                </div>
                {needsBreakReminder ? (
                  <p className="mt-2 text-xs font-medium text-amber-800">
                    Lembrete (CLT, art. 71): registre o seu intervalo mínimo obrigatório.
                  </p>
                ) : null}
              </div>
            ) : null}
          </Card>

          {/* Linha do tempo (celular): na vertical, só o que já foi feito e o próximo registro */}
          <Card className="no-print p-4 lg:hidden" aria-labelledby="m-timeline-titulo">
            <h2 id="m-timeline-titulo" className="flex items-center gap-3 text-lg font-bold text-slate-900">
              <IconClock size={24} className="text-blue-700" /> Linha do tempo de hoje
            </h2>
            <ol className="mt-2">
              {ordered.map((punch, idx) => {
                const label = stepKinds[idx] ? STEP_LABELS[stepKinds[idx]] : 'Marcação adicional';
                return (
                  <li key={punch.id} className="relative pl-9">
                    <span aria-hidden="true" className="absolute left-1.5 top-5 size-3.5 rounded-full bg-blue-700" />
                    {idx < ordered.length - 1 || idx + 1 < stepKinds.length ? (
                      <span aria-hidden="true" className="absolute -bottom-5 left-3 top-8 w-0.5 bg-blue-700" />
                    ) : null}
                    <button
                      type="button"
                      onClick={() => showReceipt(punch)}
                      aria-label={`Ver comprovante: ${label} às ${hhmm(punch.punched_at, punch.branch_timezone)}`}
                      className="flex min-h-13 w-full items-center gap-2 border-b border-slate-100 text-left"
                    >
                      <span className="flex-1 font-semibold text-slate-900">{label}</span>
                      <span className="tabular-nums text-slate-900">{hhmm(punch.punched_at, punch.branch_timezone)}</span>
                      <IconChevronRight size={18} className="text-slate-500" />
                    </button>
                  </li>
                );
              })}
              {ordered.length < stepKinds.length ? (
                <li className="relative flex min-h-14 items-center gap-2 pl-9">
                  <span
                    aria-hidden="true"
                    className="absolute left-1.5 top-5 size-3.5 rounded-full border-2 border-slate-400 bg-white"
                  />
                  <span className="flex-1">
                    <span className="block font-semibold text-slate-900">Próximo registro</span>
                    <span className="block text-sm text-slate-600">{STEP_LABELS[stepKinds[ordered.length]!]}</span>
                  </span>
                  <ExpectedTime value={expectedAt[stepKinds[ordered.length]!]} />
                </li>
              ) : null}
            </ol>
          </Card>

          {upcomingSteps.length > 0 ? (
            <Card className="no-print p-4 lg:hidden" aria-labelledby="m-previstos-titulo">
              <h2 id="m-previstos-titulo" className="flex items-center gap-3 text-lg font-bold text-slate-900">
                <IconCalendar size={24} className="text-blue-700" /> Próximos horários previstos
              </h2>
              <ul className="mt-2 divide-y divide-slate-100">
                {upcomingSteps.map((kind) => (
                  <li key={kind} className="flex items-center gap-3 py-2.5">
                    <IconTile>{kind === 'OUT' ? <IconEnter /> : <IconCoffee />}</IconTile>
                    <span className="flex-1 font-medium text-slate-900">{STEP_LABELS[kind]}</span>
                    <ExpectedTime value={expectedAt[kind]} />
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {/* Linha do tempo (computador) */}
          <Card className="no-print hidden p-8 lg:block" aria-labelledby="timeline-titulo">
            <CardHeader
              icon={<IconTimer />}
              title="Linha do tempo de marcações"
              titleId="timeline-titulo"
              subtitle="Toque numa marcação feita para ver o comprovante."
              action={
                todaySummary ? (
                  <Pill tone={todaySummary.status === 'OK' ? 'green' : todaySummary.status === 'INCOMPLETE_PUNCHES' ? 'amber' : 'slate'}>
                    {SUMMARY_STATUS_LABELS[todaySummary.status]}
                  </Pill>
                ) : null
              }
            />

            <ol className={`mt-8 grid gap-6 ${stepKinds.length === 4 ? 'grid-cols-2 md:grid-cols-4' : 'grid-cols-2'}`}>
              {stepKinds.map((kind, idx) => {
                const punch = ordered[idx];
                const isNext = !punch && idx === ordered.length;
                return (
                  <li key={kind} className="relative flex flex-col items-center text-center">
                    {idx < stepKinds.length - 1 ? (
                      <span
                        aria-hidden="true"
                        className={`absolute left-1/2 top-6 hidden h-0.5 w-full md:block ${
                          ordered[idx + 1] ? 'bg-blue-600' : 'border-t-2 border-dashed border-slate-200'
                        }`}
                      />
                    ) : null}
                    <button
                      type="button"
                      disabled={!punch}
                      onClick={() => punch && showReceipt(punch)}
                      aria-label={punch ? `Ver comprovante: ${STEP_LABELS[kind]}` : STEP_LABELS[kind]}
                      className={`relative z-10 inline-flex h-12 w-12 items-center justify-center rounded-full border-2 transition ${
                        punch
                          ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
                          : isNext
                            ? 'border-blue-600 bg-white text-blue-600 ring-4 ring-blue-100'
                            : 'border-slate-200 bg-white text-slate-300'
                      }`}
                    >
                      {punch ? <IconCheck size={22} /> : <IconClock size={20} />}
                    </button>
                    <p className={`mt-3 text-sm font-semibold ${punch || isNext ? 'text-slate-900' : 'text-slate-500'}`}>
                      {STEP_LABELS[kind]}
                    </p>
                    <p className={`mt-0.5 font-mono text-base font-bold tabular-nums ${punch ? 'text-blue-700' : 'text-slate-300'}`}>
                      {punch ? hhmm(punch.punched_at, punch.branch_timezone) : '--:--'}
                    </p>
                    {isNext ? <p className="text-xs font-medium text-blue-600">Próxima</p> : null}
                  </li>
                );
              })}
            </ol>

            {extraPunches.length > 0 ? (
              <div className="mt-6 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600">
                Marcações adicionais:{' '}
                {extraPunches.map((p, i) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => showReceipt(p)}
                    className="font-mono font-semibold text-blue-700 hover:underline"
                  >
                    {hhmm(p.punched_at, p.branch_timezone)}
                    {i < extraPunches.length - 1 ? ', ' : ''}
                  </button>
                ))}
              </div>
            ) : null}

            {todaySummary && todaySummary.flags.length > 0 ? (
              <div className="mt-5 flex flex-wrap gap-2">
                {todaySummary.flags.map((flag) => (
                  <Pill key={flag} tone={flag === 'HAS_ADJUSTMENTS' || flag === 'WORK_ON_REST_DAY' ? 'blue' : 'amber'}>
                    {FLAG_LABELS[flag] ?? flag}
                  </Pill>
                ))}
              </div>
            ) : null}
          </Card>

          <div className="no-print grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4">
            <StatCard
              icon={<IconClock />}
              label="Horas trabalhadas"
              value={formatMinutesAsHours(workedMin)}
              hint={isOpen ? 'Contando agora' : 'Hoje'}
            />
            <StatCard
              icon={<IconCalendar />}
              label="Horas previstas"
              value={formatMinutesAsHours(expectedMin)}
              hint="Carga do dia"
              tone="slate"
            />
            <StatCard
              icon={<IconScale />}
              label="Saldo do dia"
              value={`${balanceMin > 0 ? '+' : ''}${formatMinutesAsHours(balanceMin)}`}
              className="max-lg:col-span-2"
              hint={isOpen || ordered.length === 0 ? 'Parcial' : 'Trabalhadas − previstas'}
              tone={balanceMin >= 0 ? 'green' : 'rose'}
              valueTone={balanceMin > 0 ? 'positive' : balanceMin < 0 ? 'negative' : 'default'}
            />
          </div>
        </div>

        {/* Coluna lateral */}
        <div className="no-print space-y-6 max-lg:hidden">
          <Card className="p-6" aria-labelledby="eventos-titulo">
            <CardHeader icon={<IconCalendar />} title="Próximos eventos" titleId="eventos-titulo" />
            {upcomingEvents.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Nenhum evento agendado.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {upcomingEvents.map((ev) => (
                  <li key={ev.id} className="flex items-center gap-3 rounded-xl p-2 hover:bg-slate-50">
                    <span className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl bg-blue-50 text-blue-700">
                      <span className="text-base font-extrabold leading-none">{ev.day}</span>
                      <span className="text-[11px] font-semibold uppercase">{ev.month}</span>
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">{ev.title}</p>
                      <p className="truncate text-xs text-slate-500">{ev.detail}</p>
                    </div>
                    <span className={ev.kind === 'VACATION' ? 'text-emerald-600' : 'text-amber-600'}>
                      {ev.kind === 'VACATION' ? <IconPalm size={18} /> : <IconTimer size={18} />}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-6" aria-labelledby="solicitacoes-titulo">
            <CardHeader icon={<IconFileText />} title="Solicitações recentes" titleId="solicitacoes-titulo" />
            {recentRequests.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Nenhuma solicitação recente.</p>
            ) : (
              <ul className="mt-4 divide-y divide-slate-100">
                {recentRequests.map((req) => (
                  <li key={req.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">{req.title}</p>
                      <p className="truncate text-xs text-slate-500">{req.detail}</p>
                    </div>
                    <Pill tone={REQUEST_STATUS_TONES[req.status]}>{REQUEST_STATUS_LABELS[req.status]}</Pill>
                  </li>
                ))}
              </ul>
            )}
            <a href={`#${ADJUSTMENT_ANCHOR}`} className={`${buttonOutlineBlue} mt-5 w-full`}>
              Solicitar ajuste
            </a>
          </Card>
        </div>
      </div>

      {/* Comprovante Portaria 671/2021 imprimível / PDF */}
      {selectedReceipt && (
        <Card className="print-only-card p-4 sm:p-8" aria-labelledby="comprovante-titulo">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
                Comprovante de Registro de Ponto do Trabalhador (REP-P)
              </p>
              <h2 id="comprovante-titulo" className="mt-0.5 text-lg font-bold text-slate-900">
                NSR #{formatNsr(selectedReceipt.nsr)}
              </h2>
            </div>
            <div className="no-print flex flex-wrap items-center gap-2">
              <a
                href={`/api/pdf/punch/${selectedReceipt.id}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <IconDownload size={16} /> Baixar PDF oficial
              </a>
              {/* O WebView do app não imprime; lá, use o PDF. */}
              {nativeApp ? null : (
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <IconPrinter size={16} /> Imprimir
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                className="rounded-xl px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-50"
              >
                Fechar
              </button>
            </div>
          </div>

          <dl className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">Razão social</dt>
              <dd className="font-medium text-slate-900">{selectedReceipt.company_legal_name}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">CNPJ</dt>
              <dd className="font-mono font-medium text-slate-900">{formatCnpj(selectedReceipt.company_cnpj)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Colaborador</dt>
              <dd className="font-medium text-slate-900">{selectedReceipt.employee_full_name}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">CPF</dt>
              <dd className="font-mono font-medium text-slate-900">{formatCpf(selectedReceipt.employee_cpf)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Data e hora ({selectedReceipt.branch_timezone})</dt>
              <dd className="font-mono font-semibold text-slate-900">
                {formatDateTimeInTimeZone(selectedReceipt.punched_at, selectedReceipt.branch_timezone)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Comprovação de local</dt>
              <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                <Pill tone={GEOFENCE_TONES[selectedReceipt.geofence_status]}>
                  {GEOFENCE_LABELS[selectedReceipt.geofence_status]}
                  {selectedReceipt.distance_meters !== null ? ` (${selectedReceipt.distance_meters} m)` : ''}
                </Pill>
                {selectedReceipt.location_verification ? (
                  <span className="text-xs text-slate-600">
                    {VERIFICATION_LABELS[selectedReceipt.location_verification]}
                  </span>
                ) : null}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-slate-500">Hash de integridade (SHA-256)</dt>
              <dd className="mt-1 break-all rounded-xl bg-slate-50 p-3 font-mono text-xs text-slate-800">
                {selectedReceipt.integrity_hash}
              </dd>
            </div>
          </dl>
        </Card>
      )}
    </div>
  );
}
