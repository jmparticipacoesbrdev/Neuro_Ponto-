import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export const ACTIVE_ORG_COOKIE = 'np_active_org_id';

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
}

export function canAccessPanel(role: OrgRole | null | undefined): boolean {
  return Boolean(role && PANEL_ALLOWED_ROLES.includes(role));
}

export function canManageDirectory(role: OrgRole | null | undefined): boolean {
  return Boolean(role && ADMIN_DIRECTORY_ROLES.includes(role));
}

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

  const cookieStore = await cookies();
  const requestedOrgId = cookieStore.get(ACTIVE_ORG_COOKIE)?.value;

  const activeOrg =
    memberships.find((m) => m.organizationId === requestedOrgId) ??
    memberships[0] ??
    null;

  return {
    userId: user.id,
    email: user.email ?? '',
    memberships,
    activeOrg,
  };
}
