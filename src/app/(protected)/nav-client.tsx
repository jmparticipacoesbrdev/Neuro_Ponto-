'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';
import { apiFetch, setConfirmedOrg } from '@/lib/api-fetch';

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
  pendingApprovalsCount?: number;
  children?: ReactNode;
}

interface NavItem {
  href: string;
  label: string;
  short: string;
  exact?: boolean;
  badge?: number;
}

export function NavClient({
  email,
  memberships,
  activeOrgId,
  canOpenPanel,
  canOpenDirectory,
  pendingApprovalsCount = 0,
  children,
}: NavClientProps) {
  const pathname = usePathname();
  const router = useRouter();
  // A02-04: as gravações desta aba declaram a organização que o servidor confirmou ao renderizar.
  setConfirmedOrg(activeOrgId);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);

  async function handleOrgChange(newOrgId: string) {
    setSwitching(true);
    setNavError(null);
    try {
      const res = await apiFetch('/api/active-org', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId: newOrgId }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
        setNavError(
          typeof body?.message === 'string'
            ? body.message
            : 'Não foi possível trocar de organização.',
        );
        return;
      }
      router.refresh();
    } catch {
      setNavError('Não foi possível trocar de organização. Verifique sua conexão.');
    } finally {
      setSwitching(false);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    setNavError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signOut();
      if (error) {
        setNavError('Não foi possível sair. Tente novamente.');
        return;
      }
      router.push('/login');
      router.refresh();
    } catch {
      setNavError('Não foi possível sair. Verifique sua conexão.');
    } finally {
      setSigningOut(false);
    }
  }

  const personalItems: NavItem[] = [
    { href: '/ponto', label: 'Registrar Ponto', short: 'RP' },
    { href: '/espelho', label: 'Espelho', short: 'ES' },
    { href: '/ferias', label: 'Ferias', short: 'FE' },
  ];

  const analyzeItems: NavItem[] = [
    ...(canOpenPanel
      ? [
          { href: '/painel', label: 'Painel RH', short: 'RH', exact: true },
          { href: '/painel/calendario', label: 'Calendário', short: 'CA' },
        ]
      : []),
    ...(canOpenDirectory
      ? [
          { href: '/painel/relatorios', label: 'Relatórios', short: 'RL' },
          { href: '/painel/auditoria', label: 'Auditoria', short: 'AU' },
        ]
      : []),
  ];

  const manageItems: NavItem[] = [
    ...(canOpenPanel
      ? [
          {
            href: '/painel/aprovacoes',
            label: 'Aprovações',
            short: 'AP',
            badge: pendingApprovalsCount,
          },
          { href: '/painel/ajustes', label: 'Ajustes', short: 'AJ' },
          { href: '/painel/ferias-sobreaviso', label: 'Ferias/Sobreaviso', short: 'FS' },
          { href: '/painel/avisos', label: 'Avisos', short: 'AV' },
        ]
      : []),
    ...(canOpenDirectory
      ? [
          { href: '/painel/fechamento', label: 'Fechamento', short: 'FC' },
          { href: '/painel/fiscal', label: 'Fiscal (AFD/AEJ)', short: 'FI' },
          { href: '/painel/totens', label: 'Totens', short: 'TT' },
          { href: '/painel/cadastros', label: 'Cadastros', short: 'CD' },
        ]
      : []),
  ];

  const isActive = (item: NavItem) =>
    item.exact ? pathname === item.href : pathname.startsWith(item.href);

  const renderGroup = (title: string, items: NavItem[]) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        {!collapsed ? (
          <p className="px-3 pt-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            {title}
          </p>
        ) : (
          <div className="my-2 border-t border-slate-200" aria-hidden="true" />
        )}
        {items.map((item) => {
          const active = isActive(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              title={collapsed ? item.label : undefined}
              onClick={() => setMobileOpen(false)}
              className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition ${
                active
                  ? 'bg-indigo-50 text-indigo-800 font-semibold'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <span
                  aria-hidden="true"
                  className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-bold ${
                    active ? 'bg-indigo-700 text-white' : 'bg-slate-200/80 text-slate-700'
                  }`}
                >
                  {item.short}
                </span>
                {!collapsed ? <span className="truncate">{item.label}</span> : null}
              </span>
              {!collapsed && item.badge && item.badge > 0 ? (
                <span
                  aria-label={`${item.badge} pendência(s)`}
                  className="ml-2 rounded-full bg-rose-700 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white"
                >
                  {item.badge}
                </span>
              ) : null}
            </Link>
          );
        })}
      </div>
    );
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white border-r border-slate-200">
      <div className="flex h-14 items-center justify-between border-b border-slate-200 px-3">
        <Link
          href="/"
          className="flex items-center gap-2 text-sm font-bold tracking-tight text-slate-900 truncate"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-700 text-xs font-extrabold text-white"
          >
            NP
          </span>
          {!collapsed ? <span>Neuro Ponto</span> : null}
        </Link>

        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-label={collapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
          className="hidden lg:inline-flex rounded-md border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
        >
          {collapsed ? '→' : '←'}
        </button>
      </div>

      <nav aria-label="Navegação principal" className="flex-1 overflow-y-auto px-2 py-3 space-y-3">
        {renderGroup('Meu Ponto', personalItems)}
        {renderGroup('Análise', analyzeItems)}
        {renderGroup('Gestão', manageItems)}
      </nav>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Sidebar Desktop */}
      <aside
        className={`no-print hidden lg:block shrink-0 transition-all duration-200 ${
          collapsed ? 'w-[72px]' : 'w-60'
        }`}
      >
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Drawer Mobile */}
      {mobileOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Menu de navegação"
          className="no-print fixed inset-0 z-50 flex lg:hidden"
        >
          <div className="w-64 max-w-[85vw] h-full shadow-2xl">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Fechar menu"
            onClick={() => setMobileOpen(false)}
            className="flex-1 bg-slate-950/40"
          />
        </div>
      ) : null}

      {/* Coluna principal */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Abrir menu de navegação"
              className="lg:hidden rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
            >
              Menu
            </button>
            <span className="text-sm font-bold text-slate-900 lg:hidden">Neuro Ponto</span>
          </div>

          <div className="flex items-center gap-3 text-sm">
            {canOpenPanel && pendingApprovalsCount > 0 ? (
              <Link
                href="/painel/aprovacoes"
                className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
              >
                <span>{pendingApprovalsCount} pendência(s)</span>
              </Link>
            ) : null}

            {memberships.length > 1 ? (
              <select
                aria-label="Organizacao ativa"
                value={activeOrgId ?? ''}
                disabled={switching}
                onChange={(e) => handleOrgChange(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
              >
                {activeOrgId ? null : (
                  <option value="" disabled>
                    Selecione a organização
                  </option>
                )}
                {memberships.map((m) => (
                  <option key={m.organizationId} value={m.organizationId}>
                    {m.organizationName} ({m.role})
                  </option>
                ))}
              </select>
            ) : memberships[0] ? (
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-800">
                {memberships[0].organizationName}
              </span>
            ) : null}

            <span className="hidden text-xs text-slate-600 md:inline">{email}</span>
            <button
              type="button"
              disabled={signingOut}
              onClick={handleSignOut}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              {signingOut ? 'Saindo...' : 'Sair'}
            </button>
          </div>
        </header>

        {navError ? (
          <div
            role="alert"
            className="no-print border-b border-rose-200 bg-rose-50 px-4 py-2 text-center text-xs font-medium text-rose-900"
          >
            {navError}
          </div>
        ) : null}

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
