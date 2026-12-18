'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { formatDateTimeInTimeZone, formatNsr } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface PunchOption {
  id: string;
  nsr: number;
  punched_at: string;
  branch_timezone: string;
}

interface SelfAdjustmentItem {
  id: string;
  adjustmentType: 'INCLUDE_PUNCH' | 'DISREGARD_PUNCH' | 'EXCUSED_ABSENCE';
  shiftDate: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
}

interface SelfAdjustmentsClientProps {
  organizationId: string;
  employeeId: string;
  todayDate: string;
  todayPunches: PunchOption[];
  adjustments: SelfAdjustmentItem[];
}

export function SelfAdjustmentsClient({
  organizationId,
  employeeId,
  todayDate,
  todayPunches,
  adjustments,
}: SelfAdjustmentsClientProps) {
  const router = useRouter();
  const [openForm, setOpenForm] = useState(false);
  const [adjType, setAdjType] = useState<'INCLUDE_PUNCH' | 'DISREGARD_PUNCH' | 'EXCUSED_ABSENCE'>(
    'INCLUDE_PUNCH',
  );
  const [shiftDate, setShiftDate] = useState(todayDate);
  const [timeStr, setTimeStr] = useState('08:00');
  const [targetPunchId, setTargetPunchId] = useState(todayPunches[0]?.id ?? '');
  const [absenceCategory, setAbsenceCategory] = useState<
    'MEDICAL_CERTIFICATE' | 'LEGAL_LEAVE' | 'COMPANY_EXCUSED' | 'OTHER'
  >('MEDICAL_CERTIFICATE');
  const [excusedMinutes, setExcusedMinutes] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const requestedPunchedAt =
        adjType === 'INCLUDE_PUNCH'
          ? new Date(`${shiftDate}T${timeStr}:00`).toISOString()
          : null;

      const res = await apiFetch('/api/adjustments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
          employeeId,
          adjustmentType: adjType,
          shiftDate,
          reason,
          requestedPunchedAt,
          targetPunchId: adjType === 'DISREGARD_PUNCH' ? targetPunchId || null : null,
          absenceCategory: adjType === 'EXCUSED_ABSENCE' ? absenceCategory : null,
          excusedMinutes:
            adjType === 'EXCUSED_ABSENCE' && excusedMinutes.trim() !== ''
              ? Number(excusedMinutes)
              : null,
        }),
      });

      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setMessage({ kind: 'err', text: payload?.message ?? 'Erro ao solicitar ajuste.' });
        return;
      }

      setReason('');
      setOpenForm(false);
      setMessage({ kind: 'ok', text: 'Solicitacao enviada para aprovacao do RH/Gestor.' });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel(id: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch(`/api/adjustments/${id}/cancel`, { method: 'POST' });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setMessage({ kind: 'err', text: payload?.message ?? 'Nao foi possivel cancelar.' });
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="no-print rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Solicitacoes de Ajuste e Abono
          </h2>
          <p className="text-xs text-slate-500">
            Batidas originais permanecem imutaveis; ajustes aprovados compoem o calculo CLT.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpenForm((prev) => !prev)}
          className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
        >
          {openForm ? 'Fechar' : 'Nova Solicitacao'}
        </button>
      </div>

      {message && (
        <div
          className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
            message.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {message.text}
        </div>
      )}

      {openForm && (
        <form onSubmit={handleSubmit} className="mt-4 space-y-3 rounded-xl bg-slate-50 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="ajuste-tipo" className="block text-xs font-medium text-slate-600">Tipo</label>
              <select
                id="ajuste-tipo"
                value={adjType}
                onChange={(e) =>
                  setAdjType(
                    e.target.value as 'INCLUDE_PUNCH' | 'DISREGARD_PUNCH' | 'EXCUSED_ABSENCE',
                  )
                }
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="INCLUDE_PUNCH">Esqueci de bater (Inclusao)</option>
                <option value="DISREGARD_PUNCH">Desconsiderar batida</option>
                <option value="EXCUSED_ABSENCE">Abono / Atestado</option>
              </select>
            </div>
            <div>
              <label htmlFor="ajuste-data-competencia" className="block text-xs font-medium text-slate-600">Data competencia</label>
              <input
                id="ajuste-data-competencia"
                type="date"
                required
                value={shiftDate}
                onChange={(e) => setShiftDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
          </div>

          {adjType === 'INCLUDE_PUNCH' && (
            <div>
              <label htmlFor="ajuste-horario-esquecido" className="block text-xs font-medium text-slate-600">Horario esquecido</label>
              <input
                id="ajuste-horario-esquecido"
                type="time"
                required
                value={timeStr}
                onChange={(e) => setTimeStr(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
          )}

          {adjType === 'DISREGARD_PUNCH' && (
            <div>
              <label htmlFor="ajuste-batida-alvo" className="block text-xs font-medium text-slate-600">Batida alvo</label>
              <select
                id="ajuste-batida-alvo"
                required
                value={targetPunchId}
                onChange={(e) => setTargetPunchId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {todayPunches.length === 0 ? (
                  <option value="">Sem batidas registradas hoje</option>
                ) : (
                  todayPunches.map((p) => (
                    <option key={p.id} value={p.id}>
                      NSR #{formatNsr(p.nsr)} —{' '}
                      {formatDateTimeInTimeZone(p.punched_at, p.branch_timezone)}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          {adjType === 'EXCUSED_ABSENCE' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="ajuste-categoria" className="block text-xs font-medium text-slate-600">Categoria</label>
                <select
                  id="ajuste-categoria"
                  value={absenceCategory}
                  onChange={(e) =>
                    setAbsenceCategory(
                      e.target.value as
                        | 'MEDICAL_CERTIFICATE'
                        | 'LEGAL_LEAVE'
                        | 'COMPANY_EXCUSED'
                        | 'OTHER',
                    )
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="MEDICAL_CERTIFICATE">Atestado Medico</option>
                  <option value="LEGAL_LEAVE">Licenca Legal</option>
                  <option value="COMPANY_EXCUSED">Abono Empresa</option>
                  <option value="OTHER">Outro</option>
                </select>
              </div>
              <div>
                <label htmlFor="ajuste-minutos-abonados" className="block text-xs font-medium text-slate-600">
                  Minutos abonados (vazio = dia inteiro)
                </label>
                <input
                  id="ajuste-minutos-abonados"
                  type="number"
                  min={1}
                  max={1440}
                  placeholder="Dia inteiro"
                  value={excusedMinutes}
                  onChange={(e) => setExcusedMinutes(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="ajuste-justificativa" className="block text-xs font-medium text-slate-600">
              Justificativa (minimo 10 caracteres)
            </label>
            <textarea
              id="ajuste-justificativa"
              required
              minLength={10}
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Descreva o motivo detalhado para auditoria..."
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {busy ? 'Enviando...' : 'Enviar Solicitacao'}
          </button>
        </form>
      )}

      {adjustments.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">Nenhuma solicitacao aberta.</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {adjustments.map((item) => (
            <li key={item.id} className="flex items-start justify-between gap-3 py-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-slate-700">
                    {item.shiftDate}
                  </span>
                  <span className="text-xs font-medium text-slate-600">{item.adjustmentType}</span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {item.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-700">{item.reason}</p>
                {item.reviewNote && (
                  <p className="mt-0.5 text-xs text-rose-700">Parecer: {item.reviewNote}</p>
                )}
              </div>
              {item.status === 'PENDING' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel(item.id)}
                  className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  Cancelar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
