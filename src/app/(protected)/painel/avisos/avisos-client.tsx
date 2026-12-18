'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface PanelNoticeItem {
  id: string;
  title: string;
  body: string;
  priority: 'INFO' | 'IMPORTANT' | 'URGENT';
  requiresAck: boolean;
  active: boolean;
  scopeLabel: string;
  publishedAt: string;
  expiresAt: string | null;
  targetCount: number;
  acknowledgedCount: number;
  acknowledgedEmployees: Array<{
    employeeId: string;
    fullName: string;
    acknowledgedAt: string;
  }>;
  pendingEmployees: Array<{
    employeeId: string;
    fullName: string;
  }>;
}

interface AvisosClientProps {
  notices: PanelNoticeItem[];
  companies: Array<{ id: string; name: string }>;
  branches: Array<{ id: string; companyId: string; name: string; companyName: string }>;
}

const PRIORITY_BADGE: Record<PanelNoticeItem['priority'], string> = {
  INFO: 'bg-sky-100 text-sky-800',
  IMPORTANT: 'bg-amber-100 text-amber-800',
  URGENT: 'bg-rose-100 text-rose-800',
};

export function AvisosClient({ notices, companies, branches }: AvisosClientProps) {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState<'INFO' | 'IMPORTANT' | 'URGENT'>('INFO');
  const [requiresAck, setRequiresAck] = useState(true);
  const [scopeType, setScopeType] = useState<'ORG' | 'COMPANY' | 'BRANCH'>('ORG');
  const [companyId, setCompanyId] = useState(companies[0]?.id ?? '');
  const [branchId, setBranchId] = useState(branches[0]?.id ?? '');
  const [expiresDate, setExpiresDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const payload = {
        title: title.trim(),
        body: body.trim(),
        priority,
        requiresAck,
        companyId: scopeType === 'COMPANY' ? companyId || null : null,
        branchId: scopeType === 'BRANCH' ? branchId || null : null,
        expiresAt: expiresDate ? new Date(`${expiresDate}T23:59:59Z`).toISOString() : null,
      };
      const res = await apiFetch('/api/notices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setErrorMsg(json?.message ?? 'Erro ao publicar aviso.');
        return;
      }
      setTitle('');
      setBody('');
      setExpiresDate('');
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive(noticeId: string) {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/notices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noticeId }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setErrorMsg(json?.message ?? 'Erro ao arquivar aviso.');
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Mural de Avisos & Confirmação de Leitura
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Publique comunicados segmentados por organização, empresa ou filial com registro imutável
          de ciência dos colaboradores.
        </p>
      </div>

      {errorMsg ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {errorMsg}
        </div>
      ) : null}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Publicar Novo Comunicado</h2>
        <form onSubmit={handlePublish} className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="aviso-titulo" className="block text-xs font-medium text-slate-700">Título</label>
              <input
                id="aviso-titulo"
                type="text"
                required
                minLength={3}
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Fechamento de ponto — conferir marcações até sexta-feira"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="aviso-prioridade" className="block text-xs font-medium text-slate-700">Prioridade</label>
              <select
                id="aviso-prioridade"
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'INFO' | 'IMPORTANT' | 'URGENT')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="INFO">Informativo</option>
                <option value="IMPORTANT">Importante</option>
                <option value="URGENT">Urgente</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="aviso-mensagem" className="block text-xs font-medium text-slate-700">Mensagem</label>
            <textarea
              id="aviso-mensagem"
              required
              minLength={5}
              maxLength={4000}
              rows={3}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Escreva as orientações para a equipe..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="aviso-segmentacao" className="block text-xs font-medium text-slate-700">Segmentação</label>
              <select
                id="aviso-segmentacao"
                value={scopeType}
                onChange={(e) => setScopeType(e.target.value as 'ORG' | 'COMPANY' | 'BRANCH')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="ORG">Toda a Organização</option>
                <option value="COMPANY">Empresa Específica</option>
                <option value="BRANCH">Filial Específica</option>
              </select>
            </div>

            {scopeType === 'COMPANY' ? (
              <div>
                <label htmlFor="aviso-empresa" className="block text-xs font-medium text-slate-700">Empresa</label>
                <select
                  id="aviso-empresa"
                  value={companyId}
                  onChange={(e) => setCompanyId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : scopeType === 'BRANCH' ? (
              <div>
                <label htmlFor="aviso-filial" className="block text-xs font-medium text-slate-700">Filial</label>
                <select
                  id="aviso-filial"
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.companyName})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div />
            )}

            <div>
              <label htmlFor="aviso-validade" className="block text-xs font-medium text-slate-700">
                Validade (opcional)
              </label>
              <input
                id="aviso-validade"
                type="date"
                value={expiresDate}
                onChange={(e) => setExpiresDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={requiresAck}
                onChange={(e) => setRequiresAck(e.target.checked)}
              />
              Exigir confirmação de leitura (&ldquo;Li e estou ciente&rdquo;)
            </label>

            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {busy ? 'Publicando...' : 'Publicar Aviso'}
            </button>
          </div>
        </form>
      </section>

      <section className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">
          Avisos Publicados ({notices.length})
        </h2>

        {notices.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Nenhum aviso publicado ainda.
          </div>
        ) : (
          notices.map((n) => {
            const pct =
              n.targetCount > 0 ? Math.round((n.acknowledgedCount / n.targetCount) * 100) : 0;
            const isExpanded = expandedId === n.id;

            return (
              <article
                key={n.id}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${PRIORITY_BADGE[n.priority]}`}
                      >
                        {n.priority}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
                        {n.scopeLabel}
                      </span>
                      {!n.active ? (
                        <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                          Arquivado
                        </span>
                      ) : null}
                    </div>
                    <h3 className="text-base font-semibold text-slate-900">{n.title}</h3>
                    <p className="whitespace-pre-wrap text-sm text-slate-600">{n.body}</p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : n.id)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      {isExpanded
                        ? 'Ocultar Leituras'
                        : `Leituras (${n.acknowledgedCount}/${n.targetCount})`}
                    </button>
                    {n.active ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleArchive(n.id)}
                        className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        Arquivar
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Barra de progresso de leitura */}
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>
                      Taxa de ciência: <strong>{n.acknowledgedCount}</strong> de{' '}
                      <strong>{n.targetCount}</strong> colaboradores ({pct}%)
                    </span>
                    <span>Publicado em {new Date(n.publishedAt).toLocaleString('pt-BR')}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                {isExpanded ? (
                  <div className="grid gap-4 border-t border-slate-100 pt-3 sm:grid-cols-2 text-xs">
                    <div>
                      <h4 className="font-semibold text-emerald-800">
                        Confirmaram Leitura ({n.acknowledgedEmployees.length})
                      </h4>
                      <ul className="mt-1.5 space-y-1 text-slate-700">
                        {n.acknowledgedEmployees.length === 0 ? (
                          <li className="text-slate-500">Nenhuma confirmação ainda.</li>
                        ) : (
                          n.acknowledgedEmployees.map((a) => (
                            <li key={a.employeeId} className="flex justify-between">
                              <span>{a.fullName}</span>
                              <span className="font-mono text-[11px] text-slate-500">
                                {new Date(a.acknowledgedAt).toLocaleString('pt-BR')}
                              </span>
                            </li>
                          ))
                        )}
                      </ul>
                    </div>

                    <div>
                      <h4 className="font-semibold text-amber-800">
                        Pendentes ({n.pendingEmployees.length})
                      </h4>
                      <ul className="mt-1.5 space-y-1 text-slate-700">
                        {n.pendingEmployees.length === 0 ? (
                          <li className="text-emerald-700">Todos confirmaram leitura!</li>
                        ) : (
                          n.pendingEmployees.map((p) => <li key={p.employeeId}>{p.fullName}</li>)
                        )}
                      </ul>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}
