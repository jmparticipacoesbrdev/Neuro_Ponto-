'use client';

import { buttonPrimary } from '@/components/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface SelfNoticeItem {
  id: string;
  title: string;
  body: string;
  priority: 'INFO' | 'IMPORTANT' | 'URGENT';
  requiresAck: boolean;
  publishedAt: string;
  expiresAt: string | null;
  acknowledged: boolean;
  acknowledgedAt: string | null;
}

const PRIORITY_STYLE: Record<SelfNoticeItem['priority'], string> = {
  INFO: 'border-sky-200 bg-sky-50/70 text-sky-950',
  IMPORTANT: 'border-amber-300 bg-amber-50/80 text-amber-950',
  URGENT: 'border-rose-300 bg-rose-50/90 text-rose-950',
};

const PRIORITY_BADGE: Record<SelfNoticeItem['priority'], string> = {
  INFO: 'bg-sky-100 text-sky-800',
  IMPORTANT: 'bg-amber-200 text-amber-900',
  URGENT: 'bg-rose-200 text-rose-900',
};

export function SelfNoticesClient({ notices }: { notices: SelfNoticeItem[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (notices.length === 0) {
    return null;
  }

  const pending = notices.filter((n) => n.requiresAck && !n.acknowledged);

  async function handleAck(noticeId: string) {
    setBusyId(noticeId);
    setErrorMsg(null);
    try {
      const res = await apiFetch(`/api/notices/${noticeId}/ack`, {
        method: 'POST',
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setErrorMsg(json?.message ?? 'Não foi possível confirmar leitura.');
        return;
      }
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section aria-labelledby="avisos-ponto-titulo" className="no-print ui-surface space-y-3 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 id="avisos-ponto-titulo" className="text-lg font-bold tracking-tight text-slate-900">
          Mural de Avisos ({pending.length > 0 ? `${pending.length} pendente(s)` : 'Em dia'})
        </h2>
      </div>

      {errorMsg ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorMsg}
        </div>
      ) : null}

      <div className="space-y-2.5">
        {notices.map((notice) => (
          <article
            key={notice.id}
            className={`rounded-xl border p-4 space-y-2 ${PRIORITY_STYLE[notice.priority]}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${PRIORITY_BADGE[notice.priority]}`}
                >
                  {notice.priority}
                </span>
                <h3 className="min-w-0 text-sm font-semibold wrap-break-word">{notice.title}</h3>
              </div>
              <span className="text-[11px] opacity-75">
                {new Date(notice.publishedAt).toLocaleDateString('pt-BR')}
              </span>
            </div>

            <p className="whitespace-pre-wrap text-sm leading-relaxed wrap-break-word">{notice.body}</p>

            <div className="flex items-center justify-end pt-1">
              {notice.acknowledged ? (
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                  Ciência confirmada em{' '}
                  {notice.acknowledgedAt
                    ? new Date(notice.acknowledgedAt).toLocaleString('pt-BR')
                    : ''}
                </span>
              ) : notice.requiresAck ? (
                <button
                  type="button"
                  disabled={busyId === notice.id}
                  onClick={() => void handleAck(notice.id)}
                  className={buttonPrimary}
                >
                  {busyId === notice.id ? 'Registrando...' : 'Li e estou ciente'}
                </button>
              ) : null}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
