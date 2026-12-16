'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';

interface MembershipItem {
  organizationId: string;
  organizationName: string;
  role: string;
}

interface NavClientProps {
  email: string;
  memberships: MembershipItem[];
  activeOrgId: string | null;
  canOpenPanel: boolean;
  canOpenDirectory: boolean;
}

export function NavClient({
  email,
  memberships,
  activeOrgId,
  canOpenPanel,
  canOpenDirectory,
}: NavClientProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [switching, setSwitching] = useState(false);

  async function handleOrgChange(newOrgId: string) {
    setSwitching(true);
    try {
      await fetch('/api/active-org', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId: newOrgId }),
      });
      router.refresh();
    } finally {
      setSwitching(false);
    }
  }

  async function handleSignOut() {
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  }

  return (
    <header className="no-print border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-6">
          <Link href="/" className="text-base font-bold tracking-tight text-slate-900">
            Neuro Ponto
          </Link>

          <nav className="flex flex-wrap items-center gap-2 text-sm">
            <Link
              href="/ponto"
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                pathname.startsWith('/ponto')
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Registrar Ponto
            </Link>
            <Link
              href="/espelho"
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                pathname.startsWith('/espelho')
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Espelho
            </Link>
            <Link
              href="/ferias"
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                pathname.startsWith('/ferias')
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Ferias
            </Link>
            {canOpenPanel && (
              <>
                <Link
                  href="/painel"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname === '/painel'
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Painel RH
                </Link>
                <Link
                  href="/painel/ajustes"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/ajustes')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Ajustes
                </Link>
                <Link
                  href="/painel/ferias-sobreaviso"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/ferias-sobreaviso')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Ferias/Sobreaviso
                </Link>
                <Link
                  href="/painel/avisos"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/avisos')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Avisos
                </Link>
              </>
            )}
            {canOpenDirectory && (
              <>
                <Link
                  href="/painel/fechamento"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/fechamento')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Fechamento
                </Link>
                <Link
                  href="/painel/relatorios"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/relatorios')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Relatórios
                </Link>
                <Link
                  href="/painel/fiscal"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/fiscal')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Fiscal (AFD/AEJ)
                </Link>
                <Link
                  href="/painel/totens"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/totens')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Totens
                </Link>
                <Link
                  href="/painel/auditoria"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/auditoria')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Auditoria
                </Link>
                <Link
                  href="/painel/cadastros"
                  className={`rounded-md px-3 py-1.5 font-medium transition ${
                    pathname.startsWith('/painel/cadastros')
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Cadastros
                </Link>
              </>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-3 text-sm">
          {memberships.length > 1 ? (
            <select
              aria-label="Organizacao ativa"
              value={activeOrgId ?? ''}
              disabled={switching}
              onChange={(e) => handleOrgChange(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
            >
              {memberships.map((m) => (
                <option key={m.organizationId} value={m.organizationId}>
                  {m.organizationName} ({m.role})
                </option>
              ))}
            </select>
          ) : memberships[0] ? (
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
              {memberships[0].organizationName}
            </span>
          ) : null}

          <span className="hidden text-xs text-slate-500 sm:inline">{email}</span>
          <button
            type="button"
            onClick={handleSignOut}
            className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            Sair
          </button>
        </div>
      </div>
    </header>
  );
}
