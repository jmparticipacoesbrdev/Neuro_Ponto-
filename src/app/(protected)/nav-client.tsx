'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createSupabaseBrowserClient } from '@/infrastructure/supabase/client';
import { apiFetch, setConfirmedOrg } from '@/lib/api-fetch';
import { useScreenTransition } from '@/components/use-screen-transition';
import {
  IconArrowLeft,
  IconBell,
  IconBrandBrain,
  IconBuilding,
  IconCalendarDays,
  IconCalendarUmbrella,
  IconCheckCircle,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconClipboardCheck,
  IconClock,
  IconDatabase,
  IconFileText,
  IconGrid,
  IconHome,
  IconList,
  IconLock,
  IconLogOut,
  IconPencil,
  IconPlane,
  IconPresentation,
  IconReceipt,
  IconShield,
  IconSiren,
  IconTablet,
  IconUser,
  IconVolume,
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
  /** Folhas por assinar e avisos por confirmar do próprio colaborador. */
  selfPendingCount?: number;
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

// Título de cada tela do colaborador no cabeçalho azul do celular, e a aba que fica acesa.
// As telas do painel não estão aqui: elas mostram o título no próprio conteúdo.
const MOBILE_SCREENS: Record<string, { title: string; tab: 'inicio' | 'ponto' | 'folha' | 'mais'; back?: string }> = {
  '/inicio': { title: 'Início', tab: 'inicio' },
  '/ponto': { title: 'Registrar ponto', tab: 'ponto', back: '/inicio' },
  '/espelho': { title: 'Folha de ponto', tab: 'folha' },
  '/banco-horas': { title: 'Banco de horas', tab: 'inicio' },
  '/solicitacoes': { title: 'Solicitações', tab: 'inicio' },
  '/ferias': { title: 'Minhas férias', tab: 'inicio' },
  '/sobreaviso': { title: 'Meu sobreaviso', tab: 'mais' },
  '/documentos': { title: 'Meus documentos', tab: 'mais' },
  '/perfil': { title: 'Perfil e configurações', tab: 'mais' },
};

const MOBILE_TABS = [
  { key: 'inicio', href: '/inicio', label: 'Início', icon: <IconHome size={24} /> },
  { key: 'ponto', href: '/ponto', label: 'Ponto', icon: <IconClock size={24} /> },
  { key: 'folha', href: '/espelho', label: 'Folha', icon: <IconFileText size={24} /> },
] as const;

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

function tabClass(active: boolean): string {
  return `flex min-h-16 w-full flex-col items-center justify-center gap-1 text-xs transition-[color,scale] duration-200 active:scale-95 ${
    active ? 'font-bold text-blue-700' : 'font-medium text-slate-600'
  }`;
}

// Cartões do menu "Mais", dois por linha.
const MENU_TILE =
  'flex min-h-12 items-center gap-3 rounded-2xl bg-white px-3.5 py-1 text-left leading-tight font-bold text-slate-900 shadow-sm transition-[scale] duration-200 active:scale-[0.97] max-[360px]:gap-2 max-[360px]:px-2.5 max-[360px]:text-sm';
const MENU_TILE_ICON = 'shrink-0 text-blue-700 [&>svg]:size-7 max-[360px]:[&>svg]:size-6';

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
  selfPendingCount = 0,
  children,
}: NavClientProps) {
  const pathname = usePathname();
  const router = useRouter();
  const contentRef = useRef<HTMLElement>(null);
  const { pendingPath } = useScreenTransition(contentRef);
  // O menu e as abas marcam o destino já no toque, sem esperar o servidor.
  const highlightedPath = pendingPath ?? pathname;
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

  // O botão voltar do celular também fecha o menu, que cobre a tela toda.
  useEffect(() => {
    navigationRef.current?.close();
  }, [pathname]);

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
    navigationRef.current?.close(); // o aviso de erro fica na página, atrás do menu do celular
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
    { href: '/espelho', label: 'Folha de ponto', icon: <IconFileText /> },
    { href: '/banco-horas', label: 'Banco de horas', icon: <IconDatabase /> },
    { href: '/solicitacoes', label: 'Solicitações', icon: <IconClipboardCheck /> },
    { href: '/ferias', label: 'Férias', icon: <IconCalendarUmbrella /> },
    { href: '/sobreaviso', label: 'Sobreaviso', icon: <IconSiren /> },
    { href: '/documentos', label: 'Documentos', icon: <IconFileText /> },
  ];

  const analyzeItems: NavItem[] = [
    ...(canOpenPanel
      ? [
          { href: '/painel', label: 'Painel RH', icon: <IconPresentation />, exact: true },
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
          { href: '/painel/ajustes', label: 'Ajustes de ponto', icon: <IconPencil /> },
          { href: '/painel/ferias-sobreaviso', label: 'Férias e sobreaviso', icon: <IconPlane /> },
          { href: '/painel/avisos', label: 'Avisos', icon: <IconVolume /> },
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
    highlightedPath === item.href || (!item.exact && highlightedPath.startsWith(`${item.href}/`));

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
              aria-current={active && !pendingPath ? 'page' : undefined}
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

  const screen = MOBILE_SCREENS[pathname] ?? null;
  const activeTab = MOBILE_SCREENS[highlightedPath]?.tab ?? 'mais';
  const bellCount = canOpenPanel ? pendingApprovalsCount : selfPendingCount;
  const bellLabel = canOpenPanel
    ? pendingApprovalsCount > 0
      ? `${pendingApprovalsCount} aprovação(ões) pendente(s)`
      : 'Aprovações: nenhuma pendência'
    : selfPendingCount > 0
      ? `${selfPendingCount} pendência(s) sua(s)`
      : 'Suas pendências: nenhuma';

  const brandLink = (
    <Link
      href="/"
      aria-label="Neuro Ponto — início"
      onClick={() => navigationRef.current?.close()}
      className="flex min-h-11 items-center gap-2.5 lg:hidden"
    >
      <IconBrandBrain size={32} />
      <span className="text-xl tracking-tight">
        Neuro <strong className="font-extrabold">Ponto</strong>
      </span>
    </Link>
  );

  const bellLink = activeOrgId ? (
    <Link
      href={canOpenPanel ? '/painel/aprovacoes' : '/inicio#pendencias'}
      aria-label={bellLabel}
      onClick={() => navigationRef.current?.close()}
      className={`relative inline-flex size-11 items-center justify-center rounded-xl text-white hover:bg-white/10 lg:text-slate-600 lg:hover:bg-slate-50 lg:hover:text-slate-900 ${
        canOpenPanel ? '' : 'lg:hidden'
      }`}
    >
      <IconBell size={24} />
      {bellCount > 0 ? (
        <span className="absolute right-1 top-1 inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-[18px] text-white ring-2 ring-blue-700 lg:ring-white">
          {bellCount > 99 ? '99+' : bellCount}
        </span>
      ) : null}
    </Link>
  ) : null;

  const renderTile = (item: NavItem) => {
    const active = isActive(item);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active && !pendingPath ? 'page' : undefined}
        onClick={() => navigationRef.current?.close()}
        className={`${MENU_TILE} ${active ? 'ring-2 ring-inset ring-blue-600' : ''}`}
      >
        <span className={MENU_TILE_ICON}>{item.icon}</span>
        <span className="min-w-0 flex-1">{item.label}</span>
        {(item.badge ?? 0) > 0 ? (
          <span
            aria-label={`${item.badge} pendência(s)`}
            className="rounded-full bg-rose-600 px-2 py-0.5 text-[11px] font-bold leading-none text-white"
          >
            {item.badge}
          </span>
        ) : null}
      </Link>
    );
  };

  const renderTiles = (title: string, items: NavItem[]) =>
    items.length === 0 ? null : (
      <section aria-label={title}>
        <h2 className="px-2 pb-1.5 text-lg leading-6 font-bold text-slate-900">{title}</h2>
        <div className="grid grid-cols-2 gap-2">{items.map(renderTile)}</div>
      </section>
    );

  const mobileMenu = (
    <div className="flex h-full flex-col bg-blue-100">
      <div className="bg-blue-700 px-4 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-9 text-white sm:px-8">
        <div className="flex items-center justify-between gap-3">
          {brandLink}
          {bellLink}
        </div>
      </div>
      <div className="relative -mt-7 flex items-center gap-3 rounded-3xl bg-white px-4 py-3 shadow-sm sm:px-8">
        <span
          aria-hidden="true"
          className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-blue-700 text-base font-bold text-white"
        >
          {initialsOf(nameForHeader)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold text-slate-900">{displayName ? shortName(displayName) : email}</p>
          <p className="truncate text-sm text-slate-600">
            {[roleLabel, activeMembership?.organizationName].filter(Boolean).join(' · ') || email}
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigationRef.current?.close()}
          className="min-h-11 rounded-lg px-2 font-bold text-blue-700 hover:bg-blue-50"
        >
          Fechar
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:px-8">
        <nav aria-label="Navegação principal" className="space-y-4">
          {renderTiles(
            'Meu ponto',
            personalItems.filter((item) => !MOBILE_TABS.some((t) => t.href === item.href)),
          )}
          {renderTiles('Análise', analyzeItems)}
          {renderTiles('Gestão', manageItems)}
        </nav>
        <div className="grid grid-cols-2 gap-2">
          {renderTile({ href: '/perfil', label: 'Meu perfil', icon: <IconUser /> })}
          <button type="button" disabled={signingOut} onClick={handleSignOut} className={`${MENU_TILE} disabled:opacity-50`}>
            <span className={MENU_TILE_ICON}>
              <IconLogOut />
            </span>
            <span className="min-w-0 flex-1">{signingOut ? 'Saindo…' : 'Sair'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  const sidebarContent = (compact: boolean) => (
    <div className="flex h-full flex-col border-r border-slate-200 bg-white">
      <div className={`flex h-16 shrink-0 items-center ${compact ? 'justify-center' : 'justify-between px-4'}`}>
        <Link href="/" aria-label="Neuro Ponto — início">
          <BrandLogo compact={compact} />
        </Link>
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
      {pendingPath ? <div className="screen-progress no-print" aria-hidden="true" /> : null}

      {/* Menu lateral (desktop) */}
      <aside
        className={`no-print hidden shrink-0 lg:block ${
          collapsed ? 'w-[84px]' : 'w-64'
        }`}
      >
        <div className="sticky top-0 h-dvh">{sidebarContent(collapsed)}</div>
      </aside>

      {/* Botão "Mais" (celular): cobre a tela, subindo da borda de baixo */}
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
        {mobileMenu}
      </dialog>

      <div className="flex min-w-0 flex-1 flex-col overflow-x-clip">
        {/* Um só cabeçalho: azul com o título da tela no celular, barra branca no computador. */}
        <header className="no-print z-30 flex flex-wrap items-center justify-between gap-x-3 bg-blue-700 px-4 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-4 text-white sm:px-8 lg:sticky lg:top-0 lg:h-16 lg:flex-nowrap lg:border-b lg:border-slate-200 lg:bg-white lg:py-0 lg:text-slate-900">
          {brandLink}
          <div
            className={`min-w-0 items-center gap-3 lg:order-none lg:flex lg:w-auto ${
              memberships.length > 1 ? 'order-last mt-3 flex w-full' : 'hidden'
            }`}
          >
            {memberships.length > 1 ? (
              <select
                aria-label="Organização ativa"
                value={activeOrgId ?? ''}
                disabled={switching}
                onChange={(e) => handleOrgChange(e.target.value)}
                className="min-h-11 min-w-0 truncate max-lg:w-full lg:max-w-[14rem] rounded-xl border border-slate-300 bg-white px-2 text-base font-medium text-slate-700 sm:px-3 sm:text-sm"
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
            {bellLink}

            <div className="relative max-lg:hidden" ref={userMenuRef}>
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
                  className="pop-in absolute right-0 mt-2 w-64 overflow-hidden rounded-2xl border border-slate-200 bg-white py-2 shadow-xl shadow-slate-900/10"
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

          {screen ? (
            <div className="mt-1 flex w-full items-center gap-2 lg:hidden">
              {screen.back ? (
                <Link
                  href={screen.back}
                  aria-label="Voltar para o início"
                  className="-ml-2.5 inline-flex size-11 items-center justify-center rounded-xl hover:bg-white/10"
                >
                  <IconArrowLeft size={24} />
                </Link>
              ) : null}
              <h1 className="flex min-h-11 items-center text-2xl font-bold tracking-tight">{screen.title}</h1>
            </div>
          ) : null}
        </header>

        {navError ? (
          <div
            role="alert"
            className="no-print border-b border-rose-200 bg-rose-50 px-4 py-2 text-center text-xs font-medium text-rose-900"
          >
            {navError}
          </div>
        ) : null}

        <main
          id="conteudo-principal"
          ref={contentRef}
          tabIndex={-1}
          aria-busy={pendingPath ? true : undefined}
          className="screen-content mx-auto w-full min-w-0 max-w-7xl flex-1 px-4 pt-4 pb-[calc(6.5rem+env(safe-area-inset-bottom))] sm:px-8 lg:py-8"
        >
          {children}
        </main>

        <nav
          aria-label="Atalhos"
          className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_rgb(15_23_42/6%)] lg:hidden"
        >
          <ul className="mx-auto grid max-w-xl grid-cols-4">
            {MOBILE_TABS.map((t) => (
              <li key={t.key}>
                <Link
                  href={t.href}
                  aria-current={pathname === t.href ? 'page' : undefined}
                  className={tabClass(activeTab === t.key)}
                >
                  {t.icon}
                  {t.label}
                </Link>
              </li>
            ))}
            <li>
              <button
                type="button"
                onClick={() => {
                  navigationRef.current?.showModal();
                  setMobileOpen(true);
                }}
                aria-controls="mobile-navigation"
                aria-expanded={mobileOpen}
                aria-haspopup="dialog"
                className={tabClass(activeTab === 'mais')}
              >
                <IconGrid size={24} />
                Mais
              </button>
            </li>
          </ul>
        </nav>
      </div>
    </div>
  );
}
