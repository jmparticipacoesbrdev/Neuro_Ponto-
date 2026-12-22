'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';
import { IconCheck, IconLock, IconPencil, IconShield } from '@/components/icons';
import { Card, Pill, buttonOutlineBlue, buttonPrimary, inputClass } from '@/components/ui';

function Feedback({ ok, err }: { ok: string | null; err: string | null }) {
  if (err) {
    return (
      <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
        {err}
      </p>
    );
  }
  if (ok) {
    return (
      <p role="status" className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
        {ok}
      </p>
    );
  }
  return null;
}

interface BiometricConsentCardProps {
  employeeId: string;
  consentStatus: 'GRANTED' | 'REVOKED' | 'NONE';
  grantedAt: string | null;
  revokedAt: string | null;
  termVersion: string;
  termText: string;
}

/** Consentimento LGPD para uso de biometria no totem (conceder lendo o termo, ou revogar e eliminar). */
export function BiometricConsentCard({
  employeeId,
  consentStatus,
  grantedAt,
  revokedAt,
  termVersion,
  termText,
}: BiometricConsentCardProps) {
  const router = useRouter();
  const [showTerm, setShowTerm] = useState(false);
  const [acceptedTerm, setAcceptedTerm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function handleGrant() {
    if (!acceptedTerm) return;
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const res = await apiFetch('/api/lgpd/biometrics/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepted: true, employeeId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(json.message ?? 'Erro ao conceder consentimento.');
        return;
      }
      setOk('Consentimento biométrico registrado.');
      setShowTerm(false);
      router.refresh();
    } catch {
      setErr('Falha de rede. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke() {
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const res = await apiFetch('/api/lgpd/biometrics/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId,
          reason: 'Revogação solicitada pelo titular via perfil (LGPD Art. 18 VI)',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(json.message ?? 'Erro ao revogar consentimento.');
        return;
      }
      setOk(
        `Consentimento revogado. ${json.templates_deleted ?? 0} template(s) biométrico(s) eliminado(s) do banco.`,
      );
      router.refresh();
    } catch {
      setErr('Falha de rede. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }

  const status =
    consentStatus === 'GRANTED'
      ? { tone: 'green' as const, label: 'Autorizado', icon: <IconCheck size={14} /> }
      : consentStatus === 'REVOKED'
        ? { tone: 'rose' as const, label: 'Revogado', icon: undefined }
        : { tone: 'rose' as const, label: 'Não autorizado', icon: <span aria-hidden="true">✕</span> };

  return (
    <Card className="p-4 lg:p-6" aria-labelledby="biometria-titulo">
      <div className="flex items-start gap-4">
        <span className="text-blue-600">
          <IconShield size={28} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="biometria-titulo" className="text-lg font-bold text-slate-900">
            Privacidade e biometria
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Consentimento para uso de dados biométricos no registro de ponto pelo totem.
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
          <Pill tone={status.tone} icon={status.icon}>
            {status.label}
          </Pill>
          {grantedAt && consentStatus === 'GRANTED'
            ? `desde ${new Date(grantedAt).toLocaleDateString('pt-BR')}`
            : null}
          {revokedAt && consentStatus === 'REVOKED'
            ? `em ${new Date(revokedAt).toLocaleDateString('pt-BR')}`
            : null}
        </div>
        {consentStatus === 'GRANTED' ? (
          <button
            type="button"
            disabled={busy}
            onClick={handleRevoke}
            className="text-sm font-semibold text-rose-700 hover:underline disabled:opacity-50"
          >
            {busy ? 'Revogando...' : 'Revogar e excluir biometria'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setShowTerm((v) => !v)}
            aria-expanded={showTerm}
            className="text-sm font-semibold text-blue-700 hover:underline"
          >
            {showTerm ? 'Ocultar termo' : 'Ver consentimento'}
          </button>
        )}
      </div>

      <Feedback ok={ok} err={err} />

      {showTerm && consentStatus !== 'GRANTED' && (
        <div className="mt-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-xs font-semibold text-slate-800">Versão do termo: {termVersion}</p>
          <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700">
            {termText}
          </pre>
          <label className="flex items-start gap-2 text-sm text-slate-800">
            <input
              type="checkbox"
              checked={acceptedTerm}
              onChange={(e) => setAcceptedTerm(e.target.checked)}
              className="mt-1"
            />
            <span>
              Li e autorizo o tratamento do meu template biométrico criptografado para registro de ponto, ciente de
              que posso revogar e pedir a eliminação a qualquer momento.
            </span>
          </label>
          <button type="button" disabled={!acceptedTerm || busy} onClick={handleGrant} className={buttonPrimary}>
            {busy ? 'Registrando...' : 'Confirmar consentimento'}
          </button>
        </div>
      )}
    </Card>
  );
}

/** PIN de 6 dígitos usado no quiosque/totem quando a biometria não é usada. */
export function KioskPinCard() {
  const [editing, setEditing] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin)) return;
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const res = await apiFetch('/api/totem/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(json.message ?? 'Erro ao salvar PIN.');
        return;
      }
      setPin('');
      setEditing(false);
      setOk('Seu PIN do quiosque foi atualizado.');
    } catch {
      setErr('Falha de rede. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-4 lg:p-6" aria-labelledby="pin-titulo">
      <div className="flex items-start gap-4">
        <span className="text-blue-600">
          <IconLock size={28} />
        </span>
        <div>
          <h2 id="pin-titulo" className="text-lg font-bold text-slate-900">
            Segurança do quiosque
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">PIN de 6 dígitos para registrar o ponto no quiosque.</p>
        </div>
      </div>

      {editing ? (
        <form onSubmit={handleSave} className="mt-4 flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="lgpd-pin-alternativo" className="block text-sm font-medium text-slate-700">
              Novo PIN (6 dígitos)
            </label>
            <input
              id="lgpd-pin-alternativo"
              autoComplete="new-password"
              type="password"
              inputMode="numeric"
              maxLength={6}
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="••••••"
              className={`mt-1.5 ${inputClass} !w-44 font-mono tracking-[0.4em]`}
            />
          </div>
          <button type="submit" disabled={busy || pin.length !== 6} className={buttonPrimary}>
            {busy ? 'Salvando...' : 'Salvar PIN'}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              setPin('');
            }}
            className="px-2 py-2.5 text-sm font-semibold text-slate-600 hover:text-slate-900"
          >
            Cancelar
          </button>
        </form>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span className="inline-flex h-11 items-center rounded-xl bg-slate-100 px-4 text-sm text-slate-600">
            Por segurança, o PIN nunca é exibido.
          </span>
          <button type="button" onClick={() => setEditing(true)} className={`${buttonOutlineBlue} max-lg:w-full lg:ml-auto`}>
            <IconPencil size={18} /> Definir ou alterar PIN
          </button>
        </div>
      )}

      <Feedback ok={ok} err={err} />
    </Card>
  );
}
