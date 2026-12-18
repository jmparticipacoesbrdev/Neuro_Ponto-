'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface TotemDeviceItem {
  id: string;
  name: string;
  branchId: string;
  branchName: string;
  companyName: string;
  totpStepSeconds: number;
  active: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

interface BranchOption {
  id: string;
  name: string;
  companyName: string;
}

interface EmployeeLgpdItem {
  employeeId: string;
  fullName: string;
  cpf: string;
  hasLoginAccount: boolean;
  branchName: string;
  consentStatus: 'GRANTED' | 'REVOKED' | 'NONE';
  grantedAt: string | null;
  revokedAt: string | null;
  termVersion: string | null;
}

interface KioskLockoutItem {
  scope: 'EMPLOYEE' | 'DEVICE';
  subjectId: string;
  label: string;
  detail: string | null;
  failedCount: number;
  lockedUntil: string;
}

interface TotensClientProps {
  initialDevices: TotemDeviceItem[];
  branches: BranchOption[];
  employeesLgpd: EmployeeLgpdItem[];
  lockouts: KioskLockoutItem[];
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Nunca conectado';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function maskCpf(cpf: string): string {
  const digits = cpf.replace(/\D/g, '');
  if (digits.length !== 11) return cpf;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

export function TotensClient({
  initialDevices,
  branches,
  employeesLgpd,
  lockouts,
}: TotensClientProps) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [branchId, setBranchId] = useState(branches[0]?.id ?? '');
  const [totpStepSeconds, setTotpStepSeconds] = useState<15 | 30>(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = useState<{
    deviceId: string;
    deviceName: string;
    deviceKey: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const [pinTargetId, setPinTargetId] = useState<string | null>(null);
  const [pinValue, setPinValue] = useState('');
  const [pinFeedback, setPinFeedback] = useState<string | null>(null);
  const pinTargetName = employeesLgpd.find((e) => e.employeeId === pinTargetId)?.fullName ?? null;
  const [unlockReasons, setUnlockReasons] = useState<Record<string, string>>({});

  async function handleCreateDevice(e: React.FormEvent) {
    e.preventDefault();
    if (!branchId || name.trim().length < 2) return;
    setBusy(true);
    setError(null);
    setCreatedKey(null);
    try {
      const res = await apiFetch('/api/totem/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId, name: name.trim(), totpStepSeconds }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? 'Não foi possível criar o dispositivo Totem.');
        return;
      }
      setCreatedKey({
        deviceId: json.device.id,
        deviceName: json.device.name,
        deviceKey: json.deviceKey,
      });
      setName('');
      router.refresh();
    } catch {
      setError('Falha de rede ao criar dispositivo Totem.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeDevice(deviceId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/totem/devices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? 'Erro ao revogar Totem.');
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleSetEmployeePin(e: React.FormEvent) {
    e.preventDefault();
    if (!pinTargetId || !/^\d{6}$/.test(pinValue)) return;
    setBusy(true);
    setError(null);
    setPinFeedback(null);
    try {
      const res = await apiFetch('/api/totem/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId: pinTargetId, pin: pinValue }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? 'Erro ao configurar PIN.');
        return;
      }
      setPinFeedback('PIN de 6 dígitos configurado com sucesso para o colaborador.');
      setPinTargetId(null);
      setPinValue('');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeConsentForEmployee(employeeId: string) {
    setBusy(true);
    setError(null);
    setPinFeedback(null);
    try {
      const res = await apiFetch('/api/lgpd/biometrics/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId,
          reason: 'Revogação solicitada via Painel RH (LGPD Art. 18 VI)',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? 'Erro ao revogar consentimento LGPD.');
        return;
      }
      setPinFeedback(
        `Consentimento revogado e ${json.templates_deleted ?? 0} template(s) biométrico(s) eliminado(s) fisicamente.`,
      );
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleReleaseLockout(item: KioskLockoutItem) {
    const key = `${item.scope}:${item.subjectId}`;
    const reason = (unlockReasons[key] ?? '').trim();
    if (reason.length < 3) {
      setError('Informe o motivo do desbloqueio (mínimo 3 caracteres).');
      return;
    }
    setBusy(true);
    setError(null);
    setPinFeedback(null);
    try {
      const res = await apiFetch('/api/totem/lockouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: item.scope, subjectId: item.subjectId, reason }),
      });
      const json = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setError(json?.message ?? 'Erro ao liberar o bloqueio do kiosk.');
        return;
      }
      setUnlockReasons((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setPinFeedback(`Bloqueio de ${item.label} liberado e registrado na trilha de auditoria.`);
      router.refresh();
    } catch {
      setError('Falha de rede ao liberar o bloqueio.');
    } finally {
      setBusy(false);
    }
  }

  async function copyKey(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Totens (Modo Kiosk) & Biometria LGPD
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Gerencie tablets/quiosques de ponto por filial com QR Code dinâmico TOTP (15s/30s),
            PIN alternativo para colaboradores sem conta e governança de consentimento LGPD.
          </p>
        </div>
        <Link
          href="/totem"
          target="_blank"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Abrir Tela do Totem (/totem)
        </Link>
      </div>

      {initialDevices.every((d) => !d.active) ? (
        <section className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-5">
          <h2 className="text-sm font-bold text-indigo-950">
            Comece em 3 passos com o Modo Totem
          </h2>
          <ol className="mt-3 grid gap-3 text-xs text-indigo-950 sm:grid-cols-3">
            <li className="rounded-xl border border-indigo-200 bg-white p-3">
              <span className="font-bold text-indigo-700">1. Cadastre o dispositivo</span>
              <p className="mt-1 text-slate-700">
                Escolha a filial abaixo e gere a chave única de pareamento.
              </p>
            </li>
            <li className="rounded-xl border border-indigo-200 bg-white p-3">
              <span className="font-bold text-indigo-700">2. Pareie o tablet em /totem</span>
              <p className="mt-1 text-slate-700">
                Abra <code>/totem</code> no tablet da portaria e cole a chave gerada.
              </p>
            </li>
            <li className="rounded-xl border border-indigo-200 bg-white p-3">
              <span className="font-bold text-indigo-700">3. Acompanhe em Tempo Real</span>
              <p className="mt-1 text-slate-700">
                Veja cada batida QR TOTP ou CPF+PIN aparecer ao vivo no Painel RH.
              </p>
            </li>
          </ol>
        </section>
      ) : null}

      {error && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {pinFeedback && (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {pinFeedback}
        </div>
      )}

      {createdKey && (
        <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-amber-950">
              Chave de Pareamento Gerada (Exibida Uma Única Vez)
            </h2>
            <button
              type="button"
              onClick={() => copyKey(createdKey.deviceKey)}
              className="rounded-md bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
            >
              {copied ? 'Copiada!' : 'Copiar Chave'}
            </button>
          </div>
          <p className="text-xs text-amber-900">
            Dispositivo: <strong>{createdKey.deviceName}</strong> — ID:{' '}
            <code className="rounded bg-amber-100 px-1 py-0.5">{createdKey.deviceId}</code>
          </p>
          <div className="rounded-lg border border-amber-300 bg-white p-3 font-mono text-sm break-all text-slate-900">
            {createdKey.deviceKey}
          </div>
          <p className="text-xs text-amber-900">
            Cole esta chave na tela{' '}
            <Link href="/totem" target="_blank" className="underline font-semibold">
              /totem
            </Link>{' '}
            do tablet da portaria. Por segurança, apenas o hash SHA-256 fica salvo no banco.
          </p>
        </div>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Cadastrar Novo Dispositivo Totem</h2>
        <form onSubmit={handleCreateDevice} className="mt-4 grid gap-4 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label htmlFor="totem-device-name" className="block text-xs font-medium text-slate-700">
              Nome do Equipamento
            </label>
            <input
              id="totem-device-name"
              type="text"
              required
              minLength={2}
              placeholder="Ex.: Tablet Portaria Principal"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="totem-device-branch" className="block text-xs font-medium text-slate-700">
              Filial
            </label>
            <select
              id="totem-device-branch"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              required
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.companyName})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="totem-device-step" className="block text-xs font-medium text-slate-700">
              Rotação QR TOTP
            </label>
            <select
              id="totem-device-step"
              value={totpStepSeconds}
              onChange={(e) => setTotpStepSeconds(Number(e.target.value) as 15 | 30)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value={30}>A cada 30 segundos</option>
              <option value={15}>A cada 15 segundos (Alta Segurança)</option>
            </select>
          </div>

          <div className="sm:col-span-4 flex justify-end">
            <button
              type="submit"
              disabled={busy || branches.length === 0}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {busy ? 'Gerando...' : 'Gerar Dispositivo & Chave'}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">
          Dispositivos Cadastrados ({initialDevices.length})
        </h2>
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold uppercase text-slate-500">
                <th className="py-2 pr-4">Totem</th>
                <th className="py-2 pr-4">Filial / Empresa</th>
                <th className="py-2 pr-4">Rotação</th>
                <th className="py-2 pr-4">Último Sinal</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {initialDevices.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    Nenhum dispositivo Totem cadastrado ainda.
                  </td>
                </tr>
              ) : (
                initialDevices.map((d) => (
                  <tr key={d.id}>
                    <td className="py-3 pr-4">
                      <div className="font-medium text-slate-900">{d.name}</div>
                      <div className="font-mono text-xs text-slate-500">{d.id}</div>
                    </td>
                    <td className="py-3 pr-4">
                      <div className="text-slate-900">{d.branchName}</div>
                      <div className="text-xs text-slate-500">{d.companyName}</div>
                    </td>
                    <td className="py-3 pr-4">{d.totpStepSeconds}s</td>
                    <td className="py-3 pr-4 text-xs text-slate-600">
                      {formatDateTime(d.lastSeenAt)}
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          d.active
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {d.active ? 'Ativo' : 'Revogado'}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      {d.active && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRevokeDevice(d.id)}
                          aria-label={`Revogar totem ${d.name}`}
                          className="rounded-md border border-rose-300 px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Revogar
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section
        id="bloqueios"
        aria-labelledby="bloqueios-titulo"
        className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4"
      >
        <div>
          <h2 id="bloqueios-titulo" className="text-lg font-semibold text-slate-900">
            Bloqueios Ativos do Kiosk ({lockouts.length})
          </h2>
          <p className="text-xs text-slate-600">
            Após 5 PINs/biometrias inválidos em 15 minutos (por colaborador) ou 20 (por totem), o
            registro no kiosk fica bloqueado por 15 minutos. Confirme a identidade antes de liberar:
            cada liberação fica gravada com seu usuário e o motivo.
          </p>
        </div>

        {lockouts.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhum bloqueio ativo.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {lockouts.map((item) => {
              const key = `${item.scope}:${item.subjectId}`;
              const reasonId = `unlock-reason-${item.subjectId}`;
              return (
                <li key={key} className="flex flex-wrap items-end justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                        {item.scope === 'EMPLOYEE' ? 'Colaborador' : 'Totem'}
                      </span>
                      <span className="font-medium text-slate-900">{item.label}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {item.detail ? `${item.detail} • ` : ''}
                      {item.failedCount} falha(s) • bloqueado até{' '}
                      {new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short' }).format(
                        new Date(item.lockedUntil),
                      )}
                    </p>
                  </div>
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleReleaseLockout(item);
                    }}
                  >
                    <div>
                      <label htmlFor={reasonId} className="block text-xs font-medium text-slate-700">
                        Motivo do desbloqueio — {item.label}
                      </label>
                      <input
                        id={reasonId}
                        type="text"
                        required
                        minLength={3}
                        maxLength={300}
                        value={unlockReasons[key] ?? ''}
                        onChange={(e) =>
                          setUnlockReasons((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        placeholder="Ex.: identidade conferida pelo RH"
                        className="mt-1 w-64 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      aria-label={`Desbloquear ${item.label}`}
                      className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-600 disabled:opacity-60"
                    >
                      Desbloquear
                    </button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Governança Biométrica (LGPD) & PIN de Quiosque
          </h2>
          <p className="text-xs text-slate-600">
            Colaboradores sem conta de login (<code>user_id = NULL</code>) podem registrar ponto no
            Totem usando CPF + PIN de 6 dígitos configurado pelo RH.
          </p>
        </div>

        {pinTargetId && (
          <form
            onSubmit={handleSetEmployeePin}
            className="flex flex-wrap items-end gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-4"
          >
            <div>
              <label htmlFor="totem-employee-pin" className="block text-xs font-semibold text-indigo-950">
                Novo PIN de 6 dígitos (numérico)
                {pinTargetName ? ` — ${pinTargetName}` : ''}
              </label>
              <input
                id="totem-employee-pin"
                autoComplete="off"
                type="password"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                required
                value={pinValue}
                onChange={(e) => setPinValue(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="mt-1 w-40 rounded-md border border-indigo-300 bg-white px-3 py-1.5 font-mono text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={busy || pinValue.length !== 6}
              className="rounded-md bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Salvar PIN
            </button>
            <button
              type="button"
              onClick={() => {
                setPinTargetId(null);
                setPinValue('');
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700"
            >
              Cancelar
            </button>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold uppercase text-slate-500">
                <th className="py-2 pr-4">Colaborador</th>
                <th className="py-2 pr-4">Conta App</th>
                <th className="py-2 pr-4">Consentimento Biometria (LGPD)</th>
                <th className="py-2 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {employeesLgpd.map((emp) => (
                <tr key={emp.employeeId}>
                  <td className="py-3 pr-4">
                    <div className="font-medium text-slate-900">{emp.fullName}</div>
                    <div className="text-xs text-slate-500">
                      {maskCpf(emp.cpf)} • {emp.branchName}
                    </div>
                  </td>
                  <td className="py-3 pr-4">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        emp.hasLoginAccount
                          ? 'bg-sky-100 text-sky-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {emp.hasLoginAccount ? 'App + Totem' : 'Somente Totem'}
                    </span>
                  </td>
                  <td className="py-3 pr-4">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        emp.consentStatus === 'GRANTED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : emp.consentStatus === 'REVOKED'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {emp.consentStatus === 'GRANTED'
                        ? `Autorizado (${emp.termVersion ?? 'LGPD'})`
                        : emp.consentStatus === 'REVOKED'
                          ? 'Revogado (Template Eliminado)'
                          : 'Sem Consentimento'}
                    </span>
                  </td>
                  <td className="py-3 text-right space-x-2">
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Definir PIN de ${emp.fullName}`}
                      onClick={() => {
                        setPinTargetId(emp.employeeId);
                        setPinValue('');
                      }}
                      className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Definir PIN
                    </button>
                    {emp.consentStatus === 'GRANTED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleRevokeConsentForEmployee(emp.employeeId)}
                        aria-label={`Revogar LGPD de ${emp.fullName}`}
                        className="rounded-md border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                      >
                        Revogar LGPD
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
