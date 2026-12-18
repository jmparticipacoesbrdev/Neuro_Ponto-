'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface TotemLgpdClientProps {
  employeeId: string;
  consentStatus: 'GRANTED' | 'REVOKED' | 'NONE';
  grantedAt: string | null;
  revokedAt: string | null;
  termVersion: string;
  termText: string;
}

interface TotemPunchReceipt {
  nsr: number;
  punched_at: string;
  branch_name: string;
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

export function TotemLgpdClient({
  employeeId,
  consentStatus,
  grantedAt,
  revokedAt,
  termVersion,
  termText,
}: TotemLgpdClientProps) {
  const router = useRouter();

  // Estado do registro via QR/TOTP do Totem (com ciclo de idempotency_key estrito)
  const [qrInput, setQrInput] = useState('');
  const [deviceIdInput, setDeviceIdInput] = useState('');
  const [totpCodeInput, setTotpCodeInput] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeUuid());
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrReceipt, setQrReceipt] = useState<TotemPunchReceipt | null>(null);

  // Estado LGPD e PIN
  const [showTerm, setShowTerm] = useState(false);
  const [acceptedTerm, setAcceptedTerm] = useState(false);
  const [lgpdBusy, setLgpdBusy] = useState(false);
  const [lgpdFeedback, setLgpdFeedback] = useState<string | null>(null);
  const [lgpdError, setLgpdError] = useState<string | null>(null);

  const [pin, setPin] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  async function handleTotemQrPunch(e: React.FormEvent) {
    e.preventDefault();
    setQrBusy(true);
    setQrError(null);
    setQrReceipt(null);

    const payload = qrInput.trim()
      ? { idempotencyKey, qrPayload: qrInput.trim() }
      : {
          idempotencyKey,
          deviceId: deviceIdInput.trim(),
          totpCode: totpCodeInput.trim(),
        };

    try {
      const res = await apiFetch('/api/totem/punch-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();

      // Resposta definitiva do servidor (2xx ou erro de negocio 4xx) -> gera novo UUID para proxima tentativa
      setIdempotencyKey(makeUuid());

      if (!res.ok) {
        setQrError(json.message ?? 'Não foi possível registrar ponto via Totem.');
        return;
      }

      setQrReceipt(json.receipt as TotemPunchReceipt);
      setQrInput('');
      setTotpCodeInput('');
      router.refresh();
    } catch {
      // Erro de rede/timeout: preserva exatamente o mesmo idempotencyKey para retry seguro!
      setQrError('Falha de rede. Tente novamente — a chave de idempotência foi preservada.');
    } finally {
      setQrBusy(false);
    }
  }

  async function handleGrantConsent() {
    if (!acceptedTerm) return;
    setLgpdBusy(true);
    setLgpdError(null);
    setLgpdFeedback(null);
    try {
      const res = await apiFetch('/api/lgpd/biometrics/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepted: true, employeeId }),
      });
      const json = await res.json();
      if (!res.ok) {
        setLgpdError(json.message ?? 'Erro ao conceder consentimento.');
        return;
      }
      setLgpdFeedback('Consentimento biométrico LGPD registrado com sucesso.');
      setShowTerm(false);
      router.refresh();
    } finally {
      setLgpdBusy(false);
    }
  }

  async function handleRevokeConsent() {
    setLgpdBusy(true);
    setLgpdError(null);
    setLgpdFeedback(null);
    try {
      const res = await apiFetch('/api/lgpd/biometrics/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employeeId,
          reason: 'Revogação solicitada pelo titular via /ponto (LGPD Art. 18 VI)',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setLgpdError(json.message ?? 'Erro ao revogar consentimento.');
        return;
      }
      setLgpdFeedback(
        `Consentimento revogado. ${json.templates_deleted ?? 0} template(s) biométrico(s) eliminado(s) fisicamente do banco.`,
      );
      router.refresh();
    } finally {
      setLgpdBusy(false);
    }
  }

  async function handleSavePin(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin)) return;
    setPinBusy(true);
    setLgpdError(null);
    setLgpdFeedback(null);
    try {
      const res = await apiFetch('/api/totem/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const json = await res.json();
      if (!res.ok) {
        setLgpdError(json.message ?? 'Erro ao salvar PIN.');
        return;
      }
      setPin('');
      setLgpdFeedback('Seu PIN de 6 dígitos para o Totem foi atualizado com segurança.');
    } finally {
      setPinBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">
          Registrar Ponto via QR Code do Totem (TOTP)
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Cole o código lido do QR Code exibido no tablet da portaria ou informe o ID do Totem e os
          6 dígitos rotativos.
        </p>

        <form onSubmit={handleTotemQrPunch} className="mt-4 space-y-3">
          <div>
            <label htmlFor="lgpd-payload-qr-do" className="block text-xs font-medium text-slate-700">
              Payload QR do Totem (opcional se preencher ID + código abaixo)
            </label>
            <input
              id="lgpd-payload-qr-do"
              type="text"
              value={qrInput}
              onChange={(e) => setQrInput(e.target.value)}
              placeholder="neuroponto:totem:v1:<id-do-totem>:123456"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="lgpd-id-do-totem" className="block text-xs font-medium text-slate-700">ID do Totem</label>
              <input
                id="lgpd-id-do-totem"
                type="text"
                value={deviceIdInput}
                onChange={(e) => setDeviceIdInput(e.target.value)}
                placeholder="UUID exibido no rodapé do Totem"
                disabled={qrInput.trim().length > 0}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs disabled:bg-slate-50"
              />
            </div>
            <div>
              <label htmlFor="lgpd-codigo-6-digitos" className="block text-xs font-medium text-slate-700">Código 6 dígitos</label>
              <input
                id="lgpd-codigo-6-digitos"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={totpCodeInput}
                onChange={(e) => setTotpCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                disabled={qrInput.trim().length > 0}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tracking-widest disabled:bg-slate-50"
              />
            </div>
          </div>

          {qrError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {qrError}
            </div>
          )}

          {qrReceipt && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-1">
              <p className="font-semibold">
                Ponto via Totem registrado! NSR #{qrReceipt.nsr} ({qrReceipt.branch_name})
              </p>
              <p className="font-mono text-[11px] break-all">
                SHA-256: {qrReceipt.integrity_hash}
              </p>
            </div>
          )}

          <button
            type="submit"
            disabled={
              qrBusy ||
              (qrInput.trim().length === 0 &&
                (deviceIdInput.trim().length === 0 || totpCodeInput.length !== 6))
            }
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {qrBusy ? 'Validando TOTP...' : 'Confirmar Batida via Totem'}
          </button>
        </form>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Privacidade Biométrica (LGPD) & PIN de Quiosque
            </h2>
            <p className="text-xs text-slate-600">
              Status atual do consentimento biométrico:{' '}
              <strong
                className={
                  consentStatus === 'GRANTED'
                    ? 'text-emerald-700'
                    : consentStatus === 'REVOKED'
                      ? 'text-rose-700'
                      : 'text-slate-700'
                }
              >
                {consentStatus === 'GRANTED'
                  ? 'Autorizado'
                  : consentStatus === 'REVOKED'
                    ? 'Revogado (Template Eliminado)'
                    : 'Não autorizado'}
              </strong>
              {grantedAt && consentStatus === 'GRANTED'
                ? ` • desde ${new Date(grantedAt).toLocaleDateString('pt-BR')}`
                : null}
              {revokedAt && consentStatus === 'REVOKED'
                ? ` • revogado em ${new Date(revokedAt).toLocaleDateString('pt-BR')}`
                : null}
            </p>
          </div>

          {consentStatus === 'GRANTED' ? (
            <button
              type="button"
              disabled={lgpdBusy}
              onClick={handleRevokeConsent}
              className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
            >
              {lgpdBusy ? 'Revogando...' : 'Revogar & Excluir Biometria (Art. 18 VI)'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowTerm((v) => !v)}
              className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
            >
              {showTerm ? 'Ocultar Termo LGPD' : 'Ler e Autorizar Biometria'}
            </button>
          )}
        </div>

        {lgpdError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {lgpdError}
          </div>
        )}

        {lgpdFeedback && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {lgpdFeedback}
          </div>
        )}

        {showTerm && consentStatus !== 'GRANTED' && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="text-xs font-semibold text-slate-800">
              Versão do Termo: {termVersion}
            </div>
            <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-700">
              {termText}
            </pre>
            <label className="flex items-start gap-2 text-xs text-slate-800">
              <input
                type="checkbox"
                checked={acceptedTerm}
                onChange={(e) => setAcceptedTerm(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Li e autorizo expressamente o tratamento do meu template biométrico criptografado
                para registro de ponto, ciente da opção de revogação e eliminação imediata.
              </span>
            </label>
            <button
              type="button"
              disabled={!acceptedTerm || lgpdBusy}
              onClick={handleGrantConsent}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {lgpdBusy ? 'Registrando...' : 'Confirmar Consentimento LGPD'}
            </button>
          </div>
        )}

        <form onSubmit={handleSavePin} className="border-t border-slate-200 pt-4 flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="lgpd-pin-alternativo" className="block text-xs font-medium text-slate-700">
              PIN Alternativo do Totem (6 dígitos)
            </label>
            <input
              id="lgpd-pin-alternativo"
              autoComplete="new-password"
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="******"
              className="mt-1 w-40 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm tracking-widest"
            />
          </div>
          <button
            type="submit"
            disabled={pinBusy || pin.length !== 6}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {pinBusy ? 'Salvando...' : 'Atualizar PIN'}
          </button>
        </form>
      </section>
    </div>
  );
}
