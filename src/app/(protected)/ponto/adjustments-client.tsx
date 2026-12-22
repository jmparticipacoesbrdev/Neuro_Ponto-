'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api-fetch';
import { IconPencil, IconPlus } from '@/components/icons';
import { Card, CardHeader, Pill, buttonOutlineBlue } from '@/components/ui';
import { AdjustmentRequestForm, type PunchOption } from '@/components/adjustment-request-form';
import {
  ADJUSTMENT_ANCHOR,
  ADJUSTMENT_TYPE_LABELS,
  REQUEST_STATUS_LABELS,
  REQUEST_STATUS_TONES,
  formatShortDate,
} from '@/lib/request-labels';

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
  timeZone: string;
  todayPunches: PunchOption[];
  adjustments: SelfAdjustmentItem[];
}

export function SelfAdjustmentsClient({
  organizationId,
  employeeId,
  todayDate,
  timeZone,
  todayPunches,
  adjustments,
}: SelfAdjustmentsClientProps) {
  const router = useRouter();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [openForm, setOpenForm] = useState(false);
  const [initialDate, setInitialDate] = useState<string | undefined>(undefined);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Abre o formulário quando a página é aberta (ou o link é clicado) com #solicitar-ajuste.
  useEffect(() => {
    const openFromLocation = () => {
      if (window.location.hash !== `#${ADJUSTMENT_ANCHOR}`) return;
      const requested = new URLSearchParams(window.location.search).get('ajusteData');
      if (requested && /^\d{4}-\d{2}-\d{2}$/.test(requested)) setInitialDate(requested);
      setFormKey((k) => k + 1);
      setOpenForm(true);
      requestAnimationFrame(() => anchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    };
    openFromLocation();
    window.addEventListener('hashchange', openFromLocation);
    return () => window.removeEventListener('hashchange', openFromLocation);
  }, []);

  async function handleCancel(id: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch(`/api/adjustments/${id}/cancel`, { method: 'POST' });
      const payload = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setMessage({ kind: 'err', text: payload?.message ?? 'Não foi possível cancelar.' });
        return;
      }
      router.refresh();
    } catch {
      setMessage({ kind: 'err', text: 'Falha de rede. Tente novamente.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card as="section" className="no-print p-4 lg:p-6" aria-labelledby="ajustes-titulo">
      <span ref={anchorRef} id={ADJUSTMENT_ANCHOR} className="block scroll-mt-28" />
      <CardHeader
        icon={<IconPencil />}
        title="Ajustes e abonos"
        titleId="ajustes-titulo"
        subtitle="As batidas originais nunca são alteradas; ajustes aprovados entram no cálculo."
        action={
          <button type="button" aria-expanded={openForm} onClick={() => setOpenForm((prev) => !prev)} className={buttonOutlineBlue}>
            {openForm ? (
              'Fechar'
            ) : (
              <>
                <IconPlus size={18} /> Nova solicitação
              </>
            )}
          </button>
        }
      />

      {message && (
        <div
          role={message.kind === 'err' ? 'alert' : 'status'}
          className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
            message.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {message.text}
        </div>
      )}

      {openForm && (
        <div className="mt-5">
          <AdjustmentRequestForm
            key={formKey}
            organizationId={organizationId}
            employeeId={employeeId}
            todayDate={todayDate}
            timeZone={timeZone}
            todayPunches={todayPunches}
            initialDate={initialDate}
            onSent={(text) => {
              setOpenForm(false);
              setMessage({ kind: 'ok', text });
            }}
          />
        </div>
      )}

      {adjustments.length === 0 ? (
        <p className="mt-5 text-sm text-slate-500">Nenhuma solicitação de ajuste.</p>
      ) : (
        <ul className="mt-5 divide-y divide-slate-100">
          {adjustments.slice(0, 5).map((item) => (
            <li key={item.id} className="flex items-start justify-between gap-3 py-3.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">
                    {ADJUSTMENT_TYPE_LABELS[item.adjustmentType]}
                  </span>
                  <span className="text-sm text-slate-500">{formatShortDate(item.shiftDate)}</span>
                  <Pill tone={REQUEST_STATUS_TONES[item.status]}>{REQUEST_STATUS_LABELS[item.status]}</Pill>
                </div>
                <p className="mt-1 text-sm text-slate-600">{item.reason}</p>
                {item.reviewNote && <p className="mt-0.5 text-sm text-rose-700">Parecer: {item.reviewNote}</p>}
              </div>
              {item.status === 'PENDING' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel(item.id)}
                  className="shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancelar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {adjustments.length > 5 ? (
        <Link href="/solicitacoes" className="mt-2 inline-block text-sm font-semibold text-blue-700 hover:underline">
          Ver todas as solicitações
        </Link>
      ) : null}
    </Card>
  );
}
