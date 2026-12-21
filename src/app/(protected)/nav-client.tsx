'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';
import { apiFetch, setConfirmedOrg } from '@/lib/api-fetch';
import {
  IconBell,
  IconBrandBrain,
  IconBuilding,
  IconCalendarDays,
  IconChart,
  IconCheckCircle,
  IconCheckSquare,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconFileText,
  IconFolder,
  IconHome,
  IconLayers,
  IconList,
  IconLock,
  IconLogOut,
  IconMegaphone,
  IconMenu,
  IconPalm,
  IconPencil,
  IconPlane,
  IconReceipt,
  IconShield,
  IconTablet,
  IconTimer,
  IconUser,
} from '@/components/icons';

interface MembershipItem {
  organizationId: string;
  organizationName: string;
  role: string;
}

interface NavClientProps {
  email: string;
  displayName?: string | null;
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
  icon: ReactNode;
  exact?: boolean;
  badge?: number;
}

const ROLE_LABELS: Record<string, string> = {
  owner: 'Proprietário',
  admin: 'Administrador',
  hr: 'RH',
  manager: 'Gestor',
  employee: 'Colaborador',
};

function initialsOf(name: string): string {
  const parts = name
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const last = parts.length > 1 ? parts[parts.length - 1]![0] : '';
  return `${first}${last}`.toUpperCase();
}

function shortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1]}` : parts[0] ?? name;
}

function BrandLogo({ compact }: { compact: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
        <IconBrandBrain size={26} />
      </span>
      {!compact ? (
        <span className="text-xl font-extrabold tracking-tight text-slate-900">
          Neuro <span className="text-blue-600">Ponto</span>
        </span>
      ) : null}
    </span>
  );
}

export function NavClient({
  email,
  displayName,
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
  const navigationRef = useRef<HTMLDialogElement>(null);
  const accountButtonRef = useRef<HTMLButtonElement>(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)');
    const closeOnDesktop = () => {
      if (desktop.matches) navigationRef.current?.close();
    };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setUserMenuOpen(false);
        accountButtonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [userMenuOpen]);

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
    { href: '/inicio', label: 'Início', icon: <IconHome /> },
    { href: '/ponto', label: 'Registrar ponto', icon: <IconClock /> },
    { href: '/espelho', label: 'Espelho de ponto', icon: <IconFileText /> },
    { href: '/banco-horas', label: 'Banco de horas', icon: <IconLayers /> },
    { href: '/solicitacoes', label: 'Solicitações', icon: <IconCheckSquare /> },
    { href: '/ferias', label: 'Férias', icon: <IconPalm /> },
    { href: '/sobreaviso', label: 'Sobreaviso', icon: <IconTimer /> },
    { href: '/documentos', label: 'Documentos', icon: <IconFolder /> },
  ];

  const analyzeItems: NavItem[] = [
    ...(canOpenPanel
      ? [
          { href: '/painel', label: 'Painel RH', icon: <IconChart />, exact: true },
          { href: '/painel/calendario', label: 'Calendário', icon: <IconCalendarDays /> },
        ]
      : []),
    ...(canOpenDirectory
      ? [
          { href: '/painel/relatorios', label: 'Relatórios', icon: <IconList /> },
          { href: '/painel/auditoria', label: 'Auditoria', icon: <IconShield /> },
        ]
      : []),
  ];

  const manageItems: NavItem[] = [
    ...(canOpenPanel
      ? [
          {
            href: '/painel/aprovacoes',
            label: 'Aprovações',
            icon: <IconCheckCircle />,
            badge: pendingApprovalsCount,
          },
          { href: '/painel/ajustes', label: 'Ajustes', icon: <IconPencil /> },
          { href: '/painel/ferias-sobreaviso', label: 'Férias e sobreaviso', icon: <IconPlane /> },
          { href: '/painel/avisos', label: 'Avisos', icon: <IconMegaphone /> },
        ]
      : []),
    ...(canOpenDirectory
      ? [
          { href: '/painel/fechamento', label: 'Fechamento', icon: <IconLock /> },
          { href: '/painel/fiscal', label: 'Fiscal (AFD/AEJ)', icon: <IconReceipt /> },
          { href: '/painel/totens', label: 'Totens', icon: <IconTablet /> },
          { href: '/painel/cadastros', label: 'Cadastros', icon: <IconBuilding /> },
        ]
      : []),
  ];

  const isActive = (item: NavItem) =>
    pathname === item.href || (!item.exact && pathname.startsWith(`${item.href}/`));

  const activeMembership = memberships.find((m) => m.organizationId === activeOrgId) ?? null;
  const nameForHeader = displayName?.trim() || email;
  const roleLabel = activeMembership ? (ROLE_LABELS[activeMembership.role] ?? activeMembership.role) : null;

  const renderGroup = (title: string | null, items: NavItem[], compact: boolean) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        {title ? (
          !compact ? (
            <p className="px-3 pt-3 pb-1 text-xs font-semibold text-slate-600">
              {title}
            </p>
          ) : (
            <div className="mx-3 my-3 border-t border-slate-200" aria-hidden="true" />
          )
        ) : null}
        {items.map((item) => {
          const active = isActive(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              title={compact ? item.label : undefined}
              aria-current={active ? 'page' : undefined}
              onClick={() => navigationRef.current?.close()}
              className={`group flex min-h-11 items-center gap-3 rounded-xl py-2 text-sm font-medium transition-colors ${
                compact ? 'justify-center' : 'px-3'
              } ${
                active
                  ? 'bg-blue-50 font-semibold text-blue-800 ring-1 ring-inset ring-blue-200'
                  : 'text-slate-600 hover:bg-blue-50 hover:text-blue-700'
              }`}
            >
              <span className="relative shrink-0">
                {item.icon}
                {compact && (item.badge ?? 0) > 0 ? (
                  <span className="absolute -right-1.5 -top-1.5 h-2.5 w-2.5 rounded-full bg-rose-600 ring-2 ring-white" />
                ) : null}
              </span>
              {!compact ? <span className="flex-1 truncate">{item.label}</span> : null}
              {!compact && (item.badge ?? 0) > 0 ? (
                <span
                  aria-label={`${item.badge} pendência(s)`}
                  className="rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-bold leading-none text-white"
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

  const sidebarContent = (compact: boolean, mobile = false) => (
    <div className="flex h-full flex-col border-r border-slate-200 bg-white">
      <div className={`flex h-16 shrink-0 items-center ${compact ? 'justify-center' : 'justify-between px-4'}`}>
        <Link href="/" aria-label="Neuro Ponto — início" onClick={() => navigationRef.current?.close()}>
          <BrandLogo compact={compact} />
        </Link>
        {mobile ? (
          <button
            type="button"
            onClick={() => navigationRef.current?.close()}
            className="min-h-11 rounded-lg px-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            Fechar
          </button>
        ) : null}
      </div>

      <nav aria-label="Navegação principal" className="flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 pb-4">
        {renderGroup('Meu ponto', personalItems, compact)}
        {renderGroup('Análise', analyzeItems, compact)}
        {renderGroup('Gestão', manageItems, compact)}
      </nav>

      <div className="hidden border-t border-slate-100 p-3 lg:block">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-label={compact ? 'Expandir menu lateral' : 'Recolher menu lateral'}
          className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-800 ${
            compact ? 'justify-center' : ''
          }`}
        >
          {compact ? <IconChevronRight size={18} /> : <IconChevronLeft size={18} />}
          {!compact ? <span>Recolher menu</span> : null}
        </button>
      </div>
    </div>
  );

  return (
    <div className="app-shell flex min-h-dvh">
      <a href="#conteudo-principal" className="no-print sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-3">
        Ir para o conteúdo
      </a>
      {/* Menu lateral (desktop) */}
      <aside
        className={`no-print hidden shrink-0 lg:block ${
          collapsed ? 'w-[84px]' : 'w-64'
        }`}
      >
        <div className="sticky top-0 h-dvh">{sidebarContent(collapsed)}</div>
      </aside>

      {/* Menu lateral (celular) */}
      <dialog
        id="mobile-navigation"
        ref={navigationRef}
        aria-label="Menu de navegação"
        onClose={() => setMobileOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        className="mobile-navigation no-print fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none bg-transparent backdrop:bg-slate-950/45 lg:hidden"
      >
        <div className="h-full w-72 max-w-[85vw]">{sidebarContent(false, true)}</div>
      </dialog>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-16 items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 sm:gap-3 sm:px-8">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                navigationRef.current?.showModal();
                setMobileOpen(true);
              }}
              aria-label="Abrir menu de navegação"
              aria-controls="mobile-navigation"
              aria-expanded={mobileOpen}
              aria-haspopup="dialog"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 lg:hidden"
            >
              <IconMenu />
            </button>
            <span className={memberships.length > 1 ? 'hidden' : 'lg:hidden'}>
              <BrandLogo compact />
            </span>

            {memberships.length > 1 ? (
              <select
                aria-label="Organização ativa"
                value={activeOrgId ?? ''}
                disabled={switching}
                onChange={(e) => handleOrgChange(e.target.value)}
                className="min-h-11 min-w-0 max-w-[14rem] truncate rounded-xl border border-slate-300 bg-white px-2 text-base font-medium text-slate-700 sm:px-3 sm:text-sm"
              >
                {activeOrgId ? null : (
                  <option value="" disabled>
                    Selecione a organização
                  </option>
                )}
                {memberships.map((m) => (
                  <option key={m.organizationId} value={m.organizationId}>
                    {m.organizationName} ({ROLE_LABELS[m.role] ?? m.role})
                  </option>
                ))}
              </select>
            ) : memberships[0] ? (
              <span className="hidden min-w-0 items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm font-medium text-slate-600 sm:inline-flex">
                <IconBuilding size={16} />
                <span className="truncate">{memberships[0].organizationName}</span>
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1 sm:gap-4">
            {canOpenPanel ? (
              <Link
                href="/painel/aprovacoes"
                aria-label={
                  pendingApprovalsCount > 0
                    ? `${pendingApprovalsCount} aprovação(ões) pendente(s)`
                    : 'Aprovações: nenhuma pendência'
                }
                className="relative inline-flex size-11 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-50 hover:text-slate-900"
              >
                <IconBell size={22} />
                {pendingApprovalsCount > 0 ? (
                  <span className="absolute right-1 top-1 inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-[18px] text-white ring-2 ring-white">
                    {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                  </span>
                ) : null}
              </Link>
            ) : null}

            <div className="relative" ref={userMenuRef}>
              <button
                type="button"
                ref={accountButtonRef}
                aria-expanded={userMenuOpen}
                onClick={() => setUserMenuOpen((v) => !v)}
                className="flex min-h-11 items-center gap-1.5 rounded-xl px-1.5 hover:bg-slate-50 sm:gap-3"
              >
                <span
                  aria-hidden="true"
                  className="inline-flex size-9 items-center justify-center rounded-full bg-blue-700 text-sm font-bold text-white"
                >
                  {initialsOf(nameForHeader)}
                </span>
                <span className="hidden text-left md:block">
                  <span className="block max-w-40 truncate text-sm font-semibold text-slate-900">
                    {displayName ? shortName(displayName) : email}
                  </span>
                  {roleLabel ? <span className="block text-xs text-slate-500">{roleLabel}</span> : null}
                </span>
                <span className="sr-only">Menu da conta</span>
                <IconChevronDown size={16} className="text-slate-500" />
              </button>

              {userMenuOpen ? (
                <div
                  className="absolute right-0 mt-2 w-64 overflow-hidden rounded-2xl border border-slate-200 bg-white py-2 shadow-xl shadow-slate-900/10"
                >
                  <div className="border-b border-slate-100 px-4 pb-3 pt-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{nameForHeader}</p>
                    <p className="truncate text-xs text-slate-500">{email}</p>
                    {activeMembership ? (
                      <p className="mt-1 truncate text-xs text-slate-500">{activeMembership.organizationName}</p>
                    ) : null}
                  </div>
                  <Link
                    href="/perfil"
                    onClick={() => setUserMenuOpen(false)}
                    className="mt-1 flex w-full items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <IconUser size={18} />
                    Meu perfil
                  </Link>
                  <button
                    type="button"
                    disabled={signingOut}
                    onClick={handleSignOut}
                    className="mt-1 flex w-full items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <IconLogOut size={18} />
                    {signingOut ? 'Saindo…' : 'Sair'}
                  </button>
                </div>
              ) : null}
            </div>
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

        <main id="conteudo-principal" tabIndex={-1} className="mx-auto w-full min-w-0 max-w-7xl flex-1 px-4 py-6 sm:px-8 sm:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
