'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { formatDateTimeInTimeZone, formatMinutesAsHours } from '@/lib/formatters';
import { apiFetch } from '@/lib/api-fetch';

interface CycleView {
  acquisitionStart: string;
  acquisitionEnd: string;
  concessionLimit: string;
}

interface VacationView {
  id: string;
  acquisitionStart: string;
  acquisitionEnd: string;
  entitledDays: number;
  startDate: string;
  endDate: string;
  daysCount: number;
  abonoPecuniarioDays: number;
  abonoRequiresEmployerConsent: boolean;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
}

interface OnCallView {
  id: string;
  branchTimezone: string;
  startsAt: string;
  endsAt: string;
  note: string | null;
  status: 'SCHEDULED' | 'CANCELLED';
}

interface OnCallSummaryView {
  totalScheduledMinutes: number;
  activatedWorkedMinutes: number;
  standbyMinutes: number;
  standbyEquivalentPayMinutes: number;
  activatedNightClockMinutes: number;
  activatedNightReductionMinutes: number;
  interjornadaViolated: boolean;
  interjornadaDeficitMinutes: number;
}

interface FeriasClientProps {
  organizationId: string;
  employeeId: string;
  cycles: CycleView[];
  vacations: VacationView[];
  onCallShifts: OnCallView[];
  onCallSummary: OnCallSummaryView | null;
}

export function FeriasClient({
  organizationId,
  employeeId,
  cycles,
  vacations,
  onCallShifts,
  onCallSummary,
}: FeriasClientProps) {
  const router = useRouter();
  const defaultCycle = cycles[0];
  const [cycleIndex, setCycleIndex] = useState(0);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [entitledDays, setEntitledDays] = useState<12 | 18 | 24 | 30>(30);
  const [abonoDays, setAbonoDays] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const selectedCycle = cycles[cycleIndex] ?? defaultCycle;
  const maxAbono = Math.floor(entitledDays / 3);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedCycle) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/vacations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
          employeeId,
          acquisitionStart: selectedCycle.acquisitionStart,
          acquisitionEnd: selectedCycle.acquisitionEnd,
          startDate,
          endDate,
          entitledDays,
          abonoPecuniarioDays: abonoDays,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        vacation?: { abono_requires_employer_consent?: boolean };
        message?: string;
      } | null;

      if (!res.ok) {
        setFeedback({ kind: 'err', text: payload?.message ?? 'Solicitacao recusada pela CLT.' });
        return;
      }

      setStartDate('');
      setEndDate('');
      setAbonoDays(0);
      setFeedback({
        kind: 'ok',
        text: payload?.vacation?.abono_requires_employer_consent
          ? 'Ferias solicitadas! Obs.: abono fora do prazo de 15 dias (Art. 143 §1º) depende de aceite da empresa.'
          : 'Solicitacao de ferias enviada para aprovacao.',
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel(id: string) {
    setBusy(true);
    try {
      await apiFetch(`/api/vacations/${id}/cancel`, { method: 'POST' });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
          CLT Art. 130, 134 e 143
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">Minhas Ferias e Sobreaviso</h1>

        {feedback && (
          <div
            className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
              feedback.kind === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="ferias-periodo-aquisitivo" className="block text-xs font-medium text-slate-600">Periodo Aquisitivo</label>
            <select
              id="ferias-periodo-aquisitivo"
              value={cycleIndex}
              onChange={(e) => setCycleIndex(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {cycles.map((c, idx) => (
                <option key={c.acquisitionStart} value={idx}>
                  {c.acquisitionStart} a {c.acquisitionEnd} (limite {c.concessionLimit})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ferias-inicio-do-gozo" className="block text-xs font-medium text-slate-600">Inicio do Gozo</label>
            <input
              id="ferias-inicio-do-gozo"
              type="date"
              required
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="ferias-fim-do-gozo" className="block text-xs font-medium text-slate-600">Fim do Gozo</label>
            <input
              id="ferias-fim-do-gozo"
              type="date"
              required
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="ferias-direito" className="block text-xs font-medium text-slate-600">
              Direito (Art. 130 CLT)
            </label>
            <select
              id="ferias-direito"
              value={entitledDays}
              onChange={(e) => {
                const next = Number(e.target.value) as 12 | 18 | 24 | 30;
                setEntitledDays(next);
                setAbonoDays((prev) => Math.min(prev, Math.floor(next / 3)));
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value={30}>30 dias (ate 5 faltas)</option>
              <option value={24}>24 dias (6 a 14 faltas)</option>
              <option value={18}>18 dias (15 a 23 faltas)</option>
              <option value={12}>12 dias (24 a 32 faltas)</option>
            </select>
          </div>
          <div>
            <label htmlFor="ferias-abono-pecuniario" className="block text-xs font-medium text-slate-600">
              Abono Pecuniario (max {maxAbono}d = 1/3)
            </label>
            <input
              id="ferias-abono-pecuniario"
              type="number"
              min={0}
              max={maxAbono}
              value={abonoDays}
              onChange={(e) => setAbonoDays(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              Solicitar Ferias
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Solicitacoes de Ferias</h2>
        {vacations.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nenhuma solicitacao registrada.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {vacations.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <span className="font-mono font-semibold text-slate-900">
                    {v.startDate} a {v.endDate}
                  </span>
                  <span className="ml-2 text-xs text-slate-600">
                    ({v.daysCount}d gozo
                    {v.abonoPecuniarioDays > 0 ? ` + ${v.abonoPecuniarioDays}d abono` : ''} /{' '}
                    {v.entitledDays}d direito)
                  </span>
                  <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold">
                    {v.status}
                  </span>
                  {v.abonoRequiresEmployerConsent && (
                    <span className="ml-2 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800">
                      Abono fora do prazo Art. 143 §1º (depende de aceite)
                    </span>
                  )}
                </div>
                {v.status === 'PENDING' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCancel(v.id)}
                    className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700"
                  >
                    Cancelar
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Minhas Escalas de Sobreaviso</h2>
        {onCallSummary && (
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Espera (1/3)</p>
              <p className="font-mono text-sm font-bold text-slate-900">
                {formatMinutesAsHours(onCallSummary.standbyMinutes)} (eq.{' '}
                {formatMinutesAsHours(onCallSummary.standbyEquivalentPayMinutes)})
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Acionado (Trabalho)</p>
              <p className="font-mono text-sm font-bold text-indigo-700">
                {formatMinutesAsHours(onCallSummary.activatedWorkedMinutes)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Acionamento Noturno</p>
              <p className="font-mono text-sm font-bold text-slate-900">
                {formatMinutesAsHours(onCallSummary.activatedNightClockMinutes)} (+
                {onCallSummary.activatedNightReductionMinutes}m)
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Interjornada (Art. 66)</p>
              <p
                className={`font-mono text-sm font-bold ${
                  onCallSummary.interjornadaViolated ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {onCallSummary.interjornadaViolated
                  ? `Violacao (-${onCallSummary.interjornadaDeficitMinutes}m)`
                  : 'Conforme (>=11h)'}
              </p>
            </div>
          </div>
        )}
        {onCallShifts.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">Nenhuma escala de sobreaviso agendada.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-xs">
            {onCallShifts.map((s) => (
              <li key={s.id} className="flex justify-between py-2.5">
                <span className="font-mono text-slate-800">
                  {formatDateTimeInTimeZone(s.startsAt, s.branchTimezone)} →{' '}
                  {formatDateTimeInTimeZone(s.endsAt, s.branchTimezone)}
                </span>
                <span className="text-slate-600">{s.status}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
