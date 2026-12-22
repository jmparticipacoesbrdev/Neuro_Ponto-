'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';
import { IconQr } from '@/components/icons';
import { Card, CardHeader, buttonPrimary, inputClass } from '@/components/ui';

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

/** Batida pelo QR Code/TOTP exibido no totem da filial. */
export function TotemQrClient() {
  const router = useRouter();
  const [qrInput, setQrInput] = useState('');
  const [deviceIdInput, setDeviceIdInput] = useState('');
  const [totpCodeInput, setTotpCodeInput] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeUuid());
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrReceipt, setQrReceipt] = useState<TotemPunchReceipt | null>(null);

  async function handleTotemQrPunch(e: React.FormEvent) {
    e.preventDefault();
    setQrBusy(true);
    setQrError(null);
    setQrReceipt(null);

    const payload = qrInput.trim()
      ? { idempotencyKey, qrPayload: qrInput.trim() }
      : { idempotencyKey, deviceId: deviceIdInput.trim(), totpCode: totpCodeInput.trim() };

    try {
      const res = await apiFetch('/api/totem/punch-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();

      // Resposta definitiva do servidor (2xx ou erro de negócio 4xx) -> novo UUID para a próxima tentativa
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
      // Erro de rede/timeout: preserva exatamente o mesmo idempotencyKey para retry seguro
      setQrError('Falha de rede. Tente novamente — a chave de idempotência foi preservada.');
    } finally {
      setQrBusy(false);
    }
  }

  return (
    <Card className="no-print p-4 lg:p-6" aria-labelledby="totem-qr-titulo">
      <CardHeader
        icon={<IconQr />}
        title="Registrar pelo QR Code do totem"
        titleId="totem-qr-titulo"
        subtitle="Cole o código lido no tablet da portaria ou informe o ID do totem e os 6 dígitos que mudam a cada 30 s."
      />

      <form onSubmit={handleTotemQrPunch} className="mt-5 space-y-4">
        <div>
          <label htmlFor="lgpd-payload-qr-do" className="block text-sm font-medium text-slate-700">
            Código do QR (opcional se preencher ID + código abaixo)
          </label>
          <input
            id="lgpd-payload-qr-do"
            type="text"
            value={qrInput}
            onChange={(e) => setQrInput(e.target.value)}
            placeholder="neuroponto:totem:v1:<id-do-totem>:123456"
            className={`mt-1.5 ${inputClass} font-mono !text-xs`}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="lgpd-id-do-totem" className="block text-sm font-medium text-slate-700">
              ID do Totem
            </label>
            <input
              id="lgpd-id-do-totem"
              type="text"
              value={deviceIdInput}
              onChange={(e) => setDeviceIdInput(e.target.value)}
              placeholder="UUID exibido no rodapé do totem"
              disabled={qrInput.trim().length > 0}
              className={`mt-1.5 ${inputClass} font-mono !text-xs disabled:bg-slate-50`}
            />
          </div>
          <div>
            <label htmlFor="lgpd-codigo-6-digitos" className="block text-sm font-medium text-slate-700">
              Código 6 dígitos
            </label>
            <input
              id="lgpd-codigo-6-digitos"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={totpCodeInput}
              onChange={(e) => setTotpCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              disabled={qrInput.trim().length > 0}
              className={`mt-1.5 ${inputClass} font-mono tracking-widest disabled:bg-slate-50`}
            />
          </div>
        </div>

        {qrError && (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {qrError}
          </div>
        )}

        {qrReceipt && (
          <div className="space-y-1 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
            <p className="font-semibold">
              Ponto via Totem registrado! NSR #{qrReceipt.nsr} ({qrReceipt.branch_name})
            </p>
            <p className="break-all font-mono text-[11px]">SHA-256: {qrReceipt.integrity_hash}</p>
          </div>
        )}

        <button
          type="submit"
          disabled={
            qrBusy ||
            (qrInput.trim().length === 0 && (deviceIdInput.trim().length === 0 || totpCodeInput.length !== 6))
          }
          className={buttonPrimary}
        >
          {qrBusy ? 'Validando código...' : 'Confirmar Batida via Totem'}
        </button>
      </form>
    </Card>
  );
}
