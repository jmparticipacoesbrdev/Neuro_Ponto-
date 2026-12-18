'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'np_totem_device_key';

interface LiveQrResponse {
  deviceId: string;
  deviceName: string;
  branchName: string;
  branchTimezone: string;
  companyLegalName: string;
  companyCnpj: string;
  code: string;
  qrPayload: string;
  qrDataUrl: string;
  stepSeconds: 15 | 30;
  expiresInSeconds: number;
  serverTimeUtc: string;
}

interface KioskReceipt {
  nsr: number;
  employee_full_name: string;
  employee_cpf: string;
  company_legal_name: string;
  company_cnpj: string;
  branch_name: string;
  branch_timezone: string;
  punched_at: string;
  verification_method: string;
  integrity_hash: string;
  idempotent_replay?: boolean;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function formatClock(tz: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toLocaleTimeString('pt-BR');
  }
}

function formatPunchTime(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function playSuccessChime(): void {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12); // A5
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // ignore audio errors
  }
}

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

export function TotemKioskClient() {
  const [deviceKey, setDeviceKey] = useState<string | null>(null);
  const [pairingInput, setPairingInput] = useState('');
  const [qr, setQr] = useState<LiveQrResponse | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [clockText, setClockText] = useState<string>('--:--:--');
  const [qrError, setQrError] = useState<string | null>(null);
  const [copiedPayload, setCopiedPayload] = useState(false);

  // Kiosk CPF + PIN punch state (suporta colaboradores user_id = NULL)
  const [cpf, setCpf] = useState('');
  const [pin, setPin] = useState('');
  const [activeField, setActiveField] = useState<'cpf' | 'pin'>('cpf');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [showSuccessBanner, setShowSuccessBanner] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeUuid());
  const [punchBusy, setPunchBusy] = useState(false);
  const [punchError, setPunchError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<KioskReceipt | null>(null);

  const fetchingRef = useRef(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved && saved.trim().length >= 16) {
        setDeviceKey(saved.trim());
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const fetchLiveQr = useCallback(async (key: string) => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    try {
      const res = await fetch('/api/totem/qr', {
        method: 'GET',
        headers: { 'X-Totem-Device-Key': key },
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) {
        setQrError(json.message ?? 'Chave do Totem inválida ou revogada.');
        if (res.status === 401) {
          setQr(null);
        }
        return;
      }
      setQrError(null);
      const data = json as LiveQrResponse;
      setQr(data);
      setSecondsLeft(data.expiresInSeconds);
    } catch {
      setQrError('Sem conexão com o servidor. Tentando reconectar...');
    } finally {
      fetchingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!deviceKey) return;
    void fetchLiveQr(deviceKey);

    const tick = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          void fetchLiveQr(deviceKey);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(tick);
  }, [deviceKey, fetchLiveQr]);

  useEffect(() => {
    const tz = qr?.branchTimezone ?? 'America/Sao_Paulo';
    setClockText(formatClock(tz));
    const timer = window.setInterval(() => setClockText(formatClock(tz)), 1000);
    return () => window.clearInterval(timer);
  }, [qr?.branchTimezone]);

  function handlePair(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = pairingInput.trim();
    if (trimmed.length < 16) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, trimmed);
    } catch {
      // ignore
    }
    setDeviceKey(trimmed);
    setPairingInput('');
    setQrError(null);
  }

  function handleUnpair() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    setDeviceKey(null);
    setQr(null);
    setQrError(null);
    setReceipt(null);
  }

  async function handleKioskPinPunch(e: React.FormEvent) {
    e.preventDefault();
    if (!deviceKey) return;
    setPunchBusy(true);
    setPunchError(null);
    setReceipt(null);

    try {
      const res = await fetch('/api/totem/kiosk-punch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Totem-Device-Key': deviceKey,
        },
        body: JSON.stringify({
          idempotencyKey,
          cpf: cpf.replace(/\D/g, ''),
          pin,
        }),
      });
      const json = await res.json();

      // Resposta definitiva -> renova idempotencyKey
      setIdempotencyKey(makeUuid());

      if (!res.ok) {
        setPunchError(json.message ?? 'Não foi possível registrar o ponto.');
        return;
      }

      setReceipt(json.receipt as KioskReceipt);
      setCpf('');
      setPin('');
      setActiveField('cpf');
      setShowSuccessBanner(true);
      if (soundEnabled) playSuccessChime();
      window.setTimeout(() => setShowSuccessBanner(false), 2500);
    } catch {
      // Erro de rede -> mantem mesmo idempotencyKey
      setPunchError('Falha de rede. Tente novamente com segurança (idempotência preservada).');
    } finally {
      setPunchBusy(false);
    }
  }

  function handleKeypadDigit(digit: string) {
    if (activeField === 'cpf') {
      const next = (cpf + digit).slice(0, 11);
      setCpf(next);
      if (next.length === 11) setActiveField('pin');
    } else {
      setPin((prev) => (prev + digit).slice(0, 6));
    }
  }

  function handleKeypadBackspace() {
    if (activeField === 'pin') {
      if (pin.length > 0) setPin((prev) => prev.slice(0, -1));
      else setActiveField('cpf');
    } else {
      setCpf((prev) => prev.slice(0, -1));
    }
  }

  function handleKeypadClear() {
    setCpf('');
    setPin('');
    setActiveField('cpf');
    setPunchError(null);
  }

  async function handleCopyQrPayload() {
    if (!qr?.qrPayload) return;
    try {
      await navigator.clipboard.writeText(qr.qrPayload);
      setCopiedPayload(true);
      setTimeout(() => setCopiedPayload(false), 2000);
    } catch {
      setCopiedPayload(false);
    }
  }

  if (!deviceKey) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-100">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-2xl space-y-6">
          <div>
            <span className="inline-flex rounded-full bg-indigo-500/20 px-3 py-1 text-xs font-semibold text-indigo-300">
              Neuro Ponto • Modo Totem REP-P
            </span>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-white">
              Parear Dispositivo Kiosk
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              Cole a chave gerada pelo RH em <strong>Painel RH → Totens</strong> para vincular este
              tablet à filial.
            </p>
          </div>

          <form onSubmit={handlePair} className="space-y-4">
            <div>
              <label htmlFor="kiosk-chave-do-dispositivo" className="block text-xs font-medium text-slate-300">
                Chave do Dispositivo (X-Totem-Device-Key)
              </label>
              <input
                id="kiosk-chave-do-dispositivo"
                type="password"
                required
                minLength={16}
                value={pairingInput}
                onChange={(e) => setPairingInput(e.target.value)}
                placeholder="np_totem_..."
                className="mt-1.5 w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white hover:bg-indigo-500"
            >
              Ativar Modo Totem
            </button>
          </form>
        </div>
      </main>
    );
  }

  const progressPct = qr
    ? Math.max(0, Math.min(100, Math.round((secondsLeft / qr.stepSeconds) * 100)))
    : 0;

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-4 sm:p-8">
      {showSuccessBanner && receipt ? (
        <div
          role="status"
          className="fixed inset-0 z-50 flex items-center justify-center bg-emerald-950/95 p-6 text-center"
        >
          <div className="max-w-lg space-y-4 rounded-3xl border border-emerald-400/40 bg-emerald-900/60 p-8 shadow-2xl">
            <p className="text-xs font-bold uppercase tracking-widest text-emerald-300">
              Ponto Registrado · REP-P
            </p>
            <h2 className="text-3xl font-bold text-white">
              {getGreeting()}, {receipt.employee_full_name}!
            </h2>
            <p className="font-mono text-xl font-semibold text-emerald-200">
              NSR #{receipt.nsr} · {formatPunchTime(receipt.punched_at, receipt.branch_timezone)}
            </p>
          </div>
        </div>
      ) : null}

      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900 px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                Totem Ativo • Portaria MTE nº 671/2021
              </span>
            </div>
            <h1 className="mt-1 text-xl font-bold text-white">
              {qr ? `${qr.deviceName} — ${qr.branchName}` : 'Conectando ao Totem...'}
            </h1>
            {qr && (
              <p className="text-xs text-slate-400">
                {qr.companyLegalName} • CNPJ {qr.companyCnpj}
              </p>
            )}
          </div>

          <div className="flex items-center gap-5">
            <div className="text-right">
              <div className="font-mono text-3xl font-bold tracking-tight text-white">
                {clockText}
              </div>
              <div className="text-[11px] text-slate-400">
                {qr?.branchTimezone ?? 'America/Sao_Paulo'}
              </div>
            </div>
            <button
              type="button"
              onClick={handleUnpair}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              Desparear
            </button>
          </div>
        </header>

        {qrError && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-3 text-sm text-rose-200">
            {qrError}
          </div>
        )}

        <div className="grid gap-6 lg:grid-cols-2">
          {/* Coluna 1: QR Code TOTP Dinamico */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6 flex flex-col items-center text-center space-y-4">
            <div>
              <h2 className="text-lg font-bold text-white">QR Code Dinâmico (App Colaborador)</h2>
              <p className="mt-1 text-xs text-slate-400">
                Leia o QR Code ou digite o código de 6 dígitos em <strong>/ponto</strong>. O código
                rotaciona automaticamente para impedir fraudes por foto.
              </p>
            </div>

            {qr ? (
              <>
                <div className="rounded-2xl bg-white p-4 shadow-xl">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={qr.qrDataUrl}
                    alt="QR Code TOTP do Totem"
                    width={260}
                    height={260}
                    className="h-[260px] w-[260px]"
                  />
                </div>

                <div className="w-full max-w-xs space-y-2">
                  <div className="font-mono text-4xl font-bold tracking-[0.25em] text-indigo-300">
                    {qr.code.slice(0, 3)} {qr.code.slice(3)}
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-indigo-500 transition-all duration-1000"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <p className="text-xs text-slate-400">
                    Novo código em <strong className="text-white">{secondsLeft}s</strong> (janela{' '}
                    {qr.stepSeconds}s)
                  </p>
                </div>

                <div className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 text-left space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>ID do Totem</span>
                    <button
                      type="button"
                      onClick={handleCopyQrPayload}
                      className="text-indigo-400 hover:text-indigo-300"
                    >
                      {copiedPayload ? 'Payload copiado!' : 'Copiar payload QR'}
                    </button>
                  </div>
                  <div className="font-mono text-[11px] text-slate-300 break-all">
                    {qr.deviceId}
                  </div>
                </div>
              </>
            ) : (
              <div className="py-16 text-sm text-slate-400">Carregando QR Code seguro...</div>
            )}
          </section>

          {/* Coluna 2: Batida Direta no Kiosk via CPF + PIN (inclui colaboradores sem conta) */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6 flex flex-col justify-between space-y-6">
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-bold text-white">Bater Ponto Neste Totem (CPF + PIN)</h2>
                <p className="mt-1 text-xs text-slate-400">
                  Ideal para colaboradores sem login no app (<code>user_id = NULL</code>) ou que
                  optaram por não usar biometria (LGPD).
                </p>
              </div>

              <form onSubmit={handleKioskPinPunch} className="space-y-4">
                <div>
                  <label htmlFor="kiosk-cpf" className="block text-xs font-medium text-slate-300">
                    CPF (somente números)
                  </label>
                  <input
                    id="kiosk-cpf"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={14}
                    value={cpf}
                    onFocus={() => setActiveField('cpf')}
                    onChange={(e) => {
                      const next = e.target.value.replace(/\D/g, '').slice(0, 11);
                      setCpf(next);
                      if (next.length === 11) setActiveField('pin');
                    }}
                    placeholder="00000000000"
                    className={`mt-1 w-full rounded-xl border bg-slate-950 px-4 py-3 font-mono text-lg tracking-wider text-white focus:outline-none ${
                      activeField === 'cpf' ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-slate-700'
                    }`}
                  />
                </div>

                <div>
                  <label htmlFor="kiosk-pin-de-6" className="block text-xs font-medium text-slate-300">
                    PIN de 6 dígitos
                  </label>
                  <input
                    id="kiosk-pin-de-6"
                    type="password"
                    inputMode="numeric"
                    required
                    maxLength={6}
                    value={pin}
                    onFocus={() => setActiveField('pin')}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="••••••"
                    className={`mt-1 w-full rounded-xl border bg-slate-950 px-4 py-3 font-mono text-2xl tracking-[0.4em] text-white focus:outline-none ${
                      activeField === 'pin' ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-slate-700'
                    }`}
                  />
                </div>

                {/* Teclado numerico touch para tablet */}
                <div className="grid grid-cols-3 gap-2 pt-1" role="group" aria-label="Teclado numérico do Totem">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => handleKeypadDigit(d)}
                      className="rounded-xl border border-slate-700 bg-slate-800 py-3 font-mono text-xl font-bold text-white hover:bg-slate-700 active:bg-indigo-600"
                    >
                      {d}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={handleKeypadClear}
                    className="rounded-xl border border-slate-700 bg-slate-800 py-3 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    Limpar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKeypadDigit('0')}
                    className="rounded-xl border border-slate-700 bg-slate-800 py-3 font-mono text-xl font-bold text-white hover:bg-slate-700 active:bg-indigo-600"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={handleKeypadBackspace}
                    className="rounded-xl border border-slate-700 bg-slate-800 py-3 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    Apagar
                  </button>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={soundEnabled}
                    onChange={(e) => setSoundEnabled(e.target.checked)}
                  />
                  Emitir sinal sonoro suave ao confirmar batida
                </label>

                {punchError && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-3 text-sm text-rose-200">
                    {punchError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={punchBusy || cpf.length !== 11 || pin.length !== 6 || !qr}
                  className="w-full rounded-xl bg-emerald-600 px-4 py-3.5 text-base font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {punchBusy ? 'Registrando ponto...' : 'Confirmar Registro de Ponto'}
                </button>
              </form>
            </div>

            {receipt && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/50 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                    Comprovante REP-P Emitido
                  </span>
                  <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-200">
                    NSR #{receipt.nsr}
                  </span>
                </div>
                <div className="text-sm font-semibold text-white">{receipt.employee_full_name}</div>
                <div className="text-xs text-emerald-100">
                  Data/Hora: {formatPunchTime(receipt.punched_at, receipt.branch_timezone)} • Método:{' '}
                  {receipt.verification_method}
                </div>
                <div className="font-mono text-[11px] text-emerald-200/80 break-all">
                  SHA-256: {receipt.integrity_hash}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
