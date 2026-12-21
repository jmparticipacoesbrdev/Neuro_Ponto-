import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import {
  ACTIVE_ORG_COOKIE,
  ACTIVE_ORG_HEADER,
  resolveActiveOrg,
  type OrgSelectionReason,
} from '@/lib/active-org';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export { ACTIVE_ORG_COOKIE };

export type OrgRole = 'owner' | 'admin' | 'hr' | 'manager' | 'employee';

export const PANEL_ALLOWED_ROLES: ReadonlyArray<OrgRole> = [
  'owner',
  'admin',
  'hr',
  'manager',
];

export const ADMIN_DIRECTORY_ROLES: ReadonlyArray<OrgRole> = [
  'owner',
  'admin',
  'hr',
];

export interface OrgMembershipContext {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: OrgRole;
}

export interface SessionContext {
  userId: string;
  email: string;
  memberships: OrgMembershipContext[];
  activeOrg: OrgMembershipContext | null;
  /** A02-04: motivo para pedir a escolha explícita da organização (sem organização ativa). */
  orgSelection: OrgSelectionReason | null;
}

export function canAccessPanel(role: OrgRole | null | undefined): boolean {
  return Boolean(role && PANEL_ALLOWED_ROLES.includes(role));
}

export function canManageDirectory(role: OrgRole | null | undefined): boolean {
  return Boolean(role && ADMIN_DIRECTORY_ROLES.includes(role));
}

/** Nome do funcionário vinculado ao usuário na organização ativa (para o cabeçalho). */
export const getSelfDisplayName = cache(async (organizationId: string, userId: string) => {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from('employees')
    .select('full_name')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();
  return data?.full_name ?? null;
});

// React.cache: deduplica por requisicao RSC (layouts aninhados + pagina chamam esta funcao),
// evitando varias idas ao GoTrue (auth.getUser) e ao banco no mesmo render.
export const getSessionContext = cache(loadSessionContext);

async function loadSessionContext(): Promise<SessionContext | null> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return null;
  }

  const { data: rows, error: memError } = await supabase
    .from('organization_members')
    .select(
      `
      organization_id,
      role,
      active,
      organizations!inner (
        id,
        name,
        slug,
        active
      )
    `,
    )
    .eq('user_id', user.id)
    .eq('active', true);

  if (memError || !rows) {
    return {
      userId: user.id,
      email: user.email ?? '',
      memberships: [],
      activeOrg: null,
      orgSelection: null,
    };
  }

  const memberships: OrgMembershipContext[] = rows
    .map((row) => {
      const org = Array.isArray(row.organizations)
        ? row.organizations[0]
        : row.organizations;
      if (!org || !org.active) return null;
      return {
        organizationId: row.organization_id,
        organizationName: org.name,
        organizationSlug: org.slug,
        role: row.role as OrgRole,
      };
    })
    .filter((item): item is OrgMembershipContext => item !== null);

  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  // A02-04: nunca escolhe em silêncio entre vários vínculos; a página que grava declara a
  // organização que mostrava (cabeçalho), e divergência anula a organização ativa.
  const resolved = resolveActiveOrg(
    memberships,
    cookieStore.get(ACTIVE_ORG_COOKIE)?.value,
    headerStore.get(ACTIVE_ORG_HEADER),
  );

  return {
    userId: user.id,
    email: user.email ?? '',
    memberships: resolved.memberships,
    activeOrg: resolved.activeOrg,
    orgSelection: resolved.selection,
  };
}
