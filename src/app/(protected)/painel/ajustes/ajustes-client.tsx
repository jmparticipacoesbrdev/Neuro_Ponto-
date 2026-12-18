'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatDateTimeInTimeZone } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface AdjustmentItem {
  id: string;
  employeeName: string;
  employeeUserId: string | null;
  adjustmentType: 'INCLUDE_PUNCH' | 'DISREGARD_PUNCH' | 'EXCUSED_ABSENCE';
  shiftDate: string;
  requestedPunchedAt: string | null;
  targetPunchId: string | null;
  excusedMinutes: number | null;
  absenceCategory: string | null;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedAt: string;
  reviewNote: string | null;
}

interface AjustesClientProps {
  adjustments: AdjustmentItem[];
  currentUserId: string;
  currentRole: string;
}

const TYPE_LABELS: Record<AdjustmentItem['adjustmentType'], string> = {
  INCLUDE_PUNCH: 'Inclusao de Marcacao',
  DISREGARD_PUNCH: 'Desconsiderar Batida',
  EXCUSED_ABSENCE: 'Abono / Atestado',
};

const STATUS_BADGE: Record<AdjustmentItem['status'], string> = {
  PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
  APPROVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-700 border-rose-200',
  CANCELLED: 'bg-slate-100 text-slate-600 border-slate-200',
};

export function AjustesClient({
  adjustments,
  currentUserId,
  currentRole,
}: AjustesClientProps) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function submitDecision(id: string, decision: 'APPROVED' | 'REJECTED', note?: string) {
    setBusyId(id);
    setErrorMsg(null);
    try {
      const res = await apiFetch(`/api/adjustments/${id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reviewNote: note ?? null }),
      });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setErrorMsg(payload?.message ?? 'Nao foi possivel processar a revisao.');
        return;
      }
      setRejectingId(null);
      setReviewNote('');
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMsg}
        </div>
      )}

      {adjustments.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Nenhuma solicitacao encontrada neste filtro.
        </div>
      ) : (
        <div className="space-y-3">
          {adjustments.map((item) => {
            const isSelfBlocked =
              item.employeeUserId === currentUserId && currentRole !== 'owner';
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{item.employeeName}</span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                        {TYPE_LABELS[item.adjustmentType]}
                      </span>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[item.status]}`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      Competencia: <strong className="font-mono">{item.shiftDate}</strong>
                      {item.requestedPunchedAt
                        ? ` · Horario solicitado: ${formatDateTimeInTimeZone(item.requestedPunchedAt, 'America/Sao_Paulo')}`
                        : ''}
                      {item.absenceCategory
                        ? ` · Categoria: ${item.absenceCategory} (${item.excusedMinutes ? `${item.excusedMinutes} min` : 'Dia integral'})`
                        : ''}
                    </p>
                    <p className="mt-2 text-sm text-slate-800">{item.reason}</p>
                    {item.reviewNote && (
                      <p className="mt-1 text-xs text-slate-600">
                        <strong>Parecer:</strong> {item.reviewNote}
                      </p>
                    )}
                  </div>

                  {item.status === 'PENDING' && (
                    <div className="flex flex-col items-end gap-2">
                      {isSelfBlocked ? (
                        <span className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800">
                          Segregacao de funcoes: auto-aprovacao bloqueada
                        </span>
                      ) : (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => void submitDecision(item.id, 'APPROVED')}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                          >
                            Aprovar
                          </button>
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => {
                              setRejectingId(rejectingId === item.id ? null : item.id);
                              setReviewNote('');
                            }}
                            className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                          >
                            Rejeitar
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {rejectingId === item.id && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                    <input
                      aria-label="Motivo da rejeição do ajuste"
                      type="text"
                      value={reviewNote}
                      onChange={(e) => setReviewNote(e.target.value)}
                      placeholder="Motivo da rejeicao (minimo 5 caracteres)..."
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <button
                      type="button"
                      disabled={busyId === item.id || reviewNote.trim().length < 5}
                      onClick={() => void submitDecision(item.id, 'REJECTED', reviewNote)}
                      className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      Confirmar Rejeicao
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
