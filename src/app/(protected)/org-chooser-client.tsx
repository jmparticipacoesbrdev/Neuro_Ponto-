'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';

interface OrgOption {
  organizationId: string;
  organizationName: string;
  role: string;
}

interface OrgChooserClientProps {
  reason: 'FIRST_ACCESS' | 'PREFERENCE_REVOKED' | 'ORG_CHANGED';
  memberships: OrgOption[];
}

const ROLE_LABEL: Record<string, string> = {
  owner: 'proprietário',
  admin: 'administrador',
  hr: 'RH',
  manager: 'gestor',
  employee: 'colaborador',
};

// A02-04: com mais de um vínculo e sem preferência válida, a escolha é explícita.
export function OrgChooserClient({ reason, memberships }: OrgChooserClientProps) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(organizationId: string) {
    setBusy(organizationId);
    setError(null);
    try {
      const res = await apiFetch('/api/active-org', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        setError(payload?.message ?? 'Não foi possível selecionar a organização.');
        return;
      }
      router.refresh();
    } catch {
      setError('Erro de comunicação. Tente novamente.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      aria-labelledby="org-chooser-title"
      className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <h1 id="org-chooser-title" className="text-lg font-semibold text-slate-900">
        Selecione a organização
      </h1>
      {reason === 'PREFERENCE_REVOKED' ? (
        <p role="status" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Seu acesso à organização anterior foi encerrado. Escolha com qual organização deseja
          continuar.
        </p>
      ) : (
        <p className="mt-2 text-sm text-slate-600">
          Você tem acesso a mais de uma organização. Escolha com qual deseja trabalhar agora.
        </p>
      )}
      <ul className="mt-4 space-y-2">
        {memberships.map((m) => (
          <li key={m.organizationId}>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => choose(m.organizationId)}
              className="w-full rounded-lg border border-slate-300 px-4 py-2.5 text-left text-sm font-medium text-slate-800 hover:border-indigo-500 hover:bg-indigo-50 disabled:opacity-60"
            >
              {m.organizationName}{' '}
              <span className="text-xs font-normal text-slate-600">({ROLE_LABEL[m.role] ?? m.role})</span>
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}
