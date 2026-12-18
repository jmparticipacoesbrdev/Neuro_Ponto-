'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { formatDateTimeInTimeZone } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface VacationRow {
  id: string;
  employeeName: string;
  employeeUserId: string | null;
  startDate: string;
  endDate: string;
  daysCount: number;
  entitledDays: number;
  abonoPecuniarioDays: number;
  abonoRequiresEmployerConsent: boolean;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
}

interface OnCallRow {
  id: string;
  employeeName: string;
  branchTimezone: string;
  startsAt: string;
  endsAt: string;
  note: string | null;
  status: 'SCHEDULED' | 'CANCELLED';
}

interface EmployeeOption {
  id: string;
  companyId: string;
  fullName: string;
}

interface Props {
  vacations: VacationRow[];
  onCallShifts: OnCallRow[];
  employees: EmployeeOption[];
  currentUserId: string;
  currentRole: string;
}

export function FeriasSobreavisoClient({
  vacations,
  onCallShifts,
  employees,
  currentUserId,
  currentRole,
}: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [empId, setEmpId] = useState(employees[0]?.id ?? '');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [note, setNote] = useState('');

  async function handleReview(id: string, decision: 'APPROVED' | 'REJECTED') {
    setBusy(true);
    setFeedback(null);
    try {
      const reviewNote =
        decision === 'REJECTED'
          ? window.prompt('Informe o motivo da rejeicao (minimo 5 caracteres):') ?? ''
          : null;
      if (decision === 'REJECTED' && (reviewNote ?? '').trim().length < 5) {
        setFeedback({ kind: 'err', text: 'Motivo obrigatorio (minimo 5 caracteres).' });
        return;
      }

      const res = await apiFetch(`/api/vacations/${id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reviewNote }),
      });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setFeedback({ kind: 'err', text: payload?.message ?? 'Erro na revisao.' });
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleScheduleOnCall(e: FormEvent) {
    e.preventDefault();
    const emp = employees.find((item) => item.id === empId);
    if (!emp) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/on-call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: emp.companyId,
          employeeId: emp.id,
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
          note: note.trim() || null,
        }),
      });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setFeedback({ kind: 'err', text: payload?.message ?? 'Erro ao agendar sobreaviso.' });
        return;
      }
      setStartsAt('');
      setEndsAt('');
      setNote('');
      setFeedback({ kind: 'ok', text: 'Escala de sobreaviso agendada.' });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelOnCall(id: string) {
    setBusy(true);
    try {
      await apiFetch('/api/on-call', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Fila de Ferias */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Solicitacoes de Ferias</h2>
        {vacations.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nenhuma solicitacao de ferias.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {vacations.map((v) => {
              const selfBlocked =
                v.employeeUserId === currentUserId && currentRole !== 'owner';
              return (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {v.employeeName}{' '}
                      <span className="ml-1 font-mono text-xs font-normal text-slate-600">
                        {v.startDate} a {v.endDate} ({v.daysCount}d
                        {v.abonoPecuniarioDays > 0 ? ` + ${v.abonoPecuniarioDays}d abono` : ''})
                      </span>
                    </p>
                    <div className="mt-1 flex flex-wrap gap-2 text-xs">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 font-semibold">
                        {v.status}
                      </span>
                      {v.abonoRequiresEmployerConsent && (
                        <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800">
                          Abono fora do prazo Art. 143 §1º (exige aceite da empresa)
                        </span>
                      )}
                    </div>
                  </div>

                  {v.status === 'PENDING' && (
                    <div>
                      {selfBlocked ? (
                        <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-800">
                          Auto-aprovacao bloqueada
                        </span>
                      ) : (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleReview(v.id, 'APPROVED')}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white"
                          >
                            Aprovar
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleReview(v.id, 'REJECTED')}
                            className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-semibold text-rose-700"
                          >
                            Rejeitar
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Agendamento de Sobreaviso */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">
          Escalas de Sobreaviso (Teto legal 24h · Fora do expediente)
        </h2>
        <form onSubmit={handleScheduleOnCall} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <select
            aria-label="Colaborador do sobreaviso"
            value={empId}
            onChange={(e) => setEmpId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.fullName}
              </option>
            ))}
          </select>
          <input
            aria-label="Início do sobreaviso"
            type="datetime-local"
            required
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            aria-label="Fim do sobreaviso"
            type="datetime-local"
            required
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Agendar Sobreaviso
          </button>
          <input
            aria-label="Observação do sobreaviso"
            type="text"
            placeholder="Observacao opcional (ex: Plantao N2)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm sm:col-span-4"
          />
        </form>

        <ul className="mt-4 divide-y divide-slate-100 text-sm">
          {onCallShifts.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div>
                <span className="font-medium text-slate-900">{s.employeeName}</span>
                <span className="ml-2 font-mono text-xs text-slate-600">
                  {formatDateTimeInTimeZone(s.startsAt, s.branchTimezone)} →{' '}
                  {formatDateTimeInTimeZone(s.endsAt, s.branchTimezone)}
                </span>
                <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs">{s.status}</span>
              </div>
              {s.status === 'SCHEDULED' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancelOnCall(s.id)}
                  className="text-xs text-rose-600 hover:underline"
                >
                  Cancelar
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
