'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { formatDateTimeInTimeZone, formatNsr } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';
import { zonedDateTimeToUtcIso } from '@/lib/zoned-time';
import { buttonPrimary, buttonSecondary, inputClass } from '@/components/ui';

export type AdjustmentKind = 'INCLUDE_PUNCH' | 'DISREGARD_PUNCH' | 'EXCUSED_ABSENCE';
export type AbsenceCategory = 'MEDICAL_CERTIFICATE' | 'LEGAL_LEAVE' | 'COMPANY_EXCUSED' | 'OTHER';

export interface PunchOption {
  id: string;
  nsr: number;
  punched_at: string;
  branch_timezone: string;
}

interface AdjustmentRequestFormProps {
  organizationId: string;
  employeeId: string;
  todayDate: string;
  /** Fuso da filial: o horário pedido é o de lá, não o do aparelho. */
  timeZone: string;
  /** Batidas de hoje, para "desconsiderar batida"; sem elas a opção não é oferecida. */
  todayPunches: PunchOption[];
  initialType?: AdjustmentKind;
  initialCategory?: AbsenceCategory;
  initialDate?: string;
  onSent?: (message: string) => void;
  onCancel?: () => void;
}

const labelClass = 'block text-sm font-medium text-slate-700';

/** Formulário de pedido de ajuste/abono (POST /api/adjustments), usado em /ponto e /solicitacoes. */
export function AdjustmentRequestForm({
  organizationId,
  employeeId,
  todayDate,
  timeZone,
  todayPunches,
  initialType = 'INCLUDE_PUNCH',
  initialCategory = 'MEDICAL_CERTIFICATE',
  initialDate,
  onSent,
  onCancel,
}: AdjustmentRequestFormProps) {
  const router = useRouter();
  const [adjType, setAdjType] = useState<AdjustmentKind>(initialType);
  const [shiftDate, setShiftDate] = useState(initialDate ?? todayDate);
  const [timeStr, setTimeStr] = useState('08:00');
  const [targetPunchId, setTargetPunchId] = useState(todayPunches[0]?.id ?? '');
  const [absenceCategory, setAbsenceCategory] = useState<AbsenceCategory>(initialCategory);
  const [excusedMinutes, setExcusedMinutes] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const requestedPunchedAt =
        adjType === 'INCLUDE_PUNCH' ? zonedDateTimeToUtcIso(shiftDate, timeStr, timeZone) : null;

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
            adjType === 'EXCUSED_ABSENCE' && excusedMinutes.trim() !== '' ? Number(excusedMinutes) : null,
        }),
      });

      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setError(payload?.message ?? 'Erro ao enviar a solicitação.');
        return;
      }

      setReason('');
      onSent?.('Solicitação enviada para aprovação do RH/gestor.');
      router.refresh();
    } catch {
      setError('Falha de rede. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 rounded-2xl bg-slate-50 p-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="ajuste-tipo" className={labelClass}>
            Tipo
          </label>
          <select
            id="ajuste-tipo"
            value={adjType}
            onChange={(e) => setAdjType(e.target.value as AdjustmentKind)}
            className={`mt-1.5 ${inputClass}`}
          >
            <option value="INCLUDE_PUNCH">Esqueci de bater (inclusão)</option>
            {todayPunches.length > 0 ? <option value="DISREGARD_PUNCH">Desconsiderar batida de hoje</option> : null}
            <option value="EXCUSED_ABSENCE">Abono / atestado</option>
          </select>
        </div>
        <div>
          <label htmlFor="ajuste-data-competencia" className={labelClass}>
            Data
          </label>
          <input
            id="ajuste-data-competencia"
            type="date"
            required
            value={shiftDate}
            onChange={(e) => setShiftDate(e.target.value)}
            className={`mt-1.5 ${inputClass}`}
          />
        </div>
      </div>

      {adjType === 'INCLUDE_PUNCH' && (
        <div>
          <label htmlFor="ajuste-horario-esquecido" className={labelClass}>
            Horário esquecido
          </label>
          <input
            id="ajuste-horario-esquecido"
            type="time"
            required
            value={timeStr}
            onChange={(e) => setTimeStr(e.target.value)}
            className={`mt-1.5 ${inputClass}`}
          />
        </div>
      )}

      {adjType === 'DISREGARD_PUNCH' && (
        <div>
          <label htmlFor="ajuste-batida-alvo" className={labelClass}>
            Batida a desconsiderar
          </label>
          <select
            id="ajuste-batida-alvo"
            required
            value={targetPunchId}
            onChange={(e) => setTargetPunchId(e.target.value)}
            className={`mt-1.5 ${inputClass}`}
          >
            {todayPunches.map((p) => (
              <option key={p.id} value={p.id}>
                NSR #{formatNsr(p.nsr)} — {formatDateTimeInTimeZone(p.punched_at, p.branch_timezone)}
              </option>
            ))}
          </select>
        </div>
      )}

      {adjType === 'EXCUSED_ABSENCE' && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ajuste-categoria" className={labelClass}>
              Categoria
            </label>
            <select
              id="ajuste-categoria"
              value={absenceCategory}
              onChange={(e) => setAbsenceCategory(e.target.value as AbsenceCategory)}
              className={`mt-1.5 ${inputClass}`}
            >
              <option value="MEDICAL_CERTIFICATE">Atestado médico</option>
              <option value="LEGAL_LEAVE">Licença legal</option>
              <option value="COMPANY_EXCUSED">Abono da empresa</option>
              <option value="OTHER">Outro</option>
            </select>
          </div>
          <div>
            <label htmlFor="ajuste-minutos-abonados" className={labelClass}>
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
              className={`mt-1.5 ${inputClass}`}
            />
          </div>
        </div>
      )}

      <div>
        <label htmlFor="ajuste-justificativa" className={labelClass}>
          Justificativa (mínimo 10 caracteres)
        </label>
        <textarea
          id="ajuste-justificativa"
          required
          minLength={10}
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Descreva o motivo para a análise do RH..."
          className={`mt-1.5 ${inputClass}`}
        />
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className={buttonPrimary}>
          {busy ? 'Enviando...' : 'Enviar solicitação'}
        </button>
        {onCancel ? (
          <button type="button" onClick={onCancel} className={buttonSecondary}>
            Cancelar
          </button>
        ) : null}
      </div>
    </form>
  );
}
