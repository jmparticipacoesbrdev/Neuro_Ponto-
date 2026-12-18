// A02-04: seleção da organização ativa. Sem dependências de servidor: usado pela sessão
// (servidor), pelo middleware (edge) e pelo cliente (cabeçalho das gravações).

export const ACTIVE_ORG_COOKIE = 'np_active_org_id';
/** Organização confirmada na página que originou a gravação. */
export const ACTIVE_ORG_HEADER = 'x-active-org';

/**
 * Por que não há organização ativa:
 * - FIRST_ACCESS: vários vínculos e nenhuma preferência gravada;
 * - PREFERENCE_REVOKED: a preferência gravada não corresponde a um vínculo ativo;
 * - ORG_CHANGED: a página declarou uma organização diferente da ativa (outra aba trocou).
 */
export type OrgSelectionReason = 'FIRST_ACCESS' | 'PREFERENCE_REVOKED' | 'ORG_CHANGED';

interface Membership {
  organizationId: string;
  organizationName: string;
}

export function resolveActiveOrg<T extends Membership>(
  memberships: T[],
  preferredOrgId: string | null | undefined,
  declaredOrgId?: string | null,
): { memberships: T[]; activeOrg: T | null; selection: OrgSelectionReason | null } {
  const sorted = [...memberships].sort(
    (a, b) =>
      a.organizationName.localeCompare(b.organizationName, 'pt-BR') ||
      a.organizationId.localeCompare(b.organizationId),
  );
  const preferred = sorted.find((m) => m.organizationId === preferredOrgId);
  let activeOrg: T | null = preferred ?? (sorted.length === 1 ? sorted[0]! : null);
  let selection: OrgSelectionReason | null = null;
  if (!activeOrg && sorted.length > 1) {
    selection = preferredOrgId ? 'PREFERENCE_REVOKED' : 'FIRST_ACCESS';
  }
  if (declaredOrgId && declaredOrgId !== activeOrg?.organizationId) {
    activeOrg = null;
    selection = 'ORG_CHANGED';
  }
  return { memberships: sorted, activeOrg, selection };
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Gravação em /api declarando uma organização diferente da preferência atual do navegador. */
export function activeOrgHeaderConflict(input: {
  method: string;
  pathname: string;
  header: string | null | undefined;
  cookie: string | null | undefined;
}): boolean {
  if (!WRITE_METHODS.has(input.method.toUpperCase())) return false;
  if (!input.pathname.startsWith('/api/') || input.pathname === '/api/active-org') return false;
  return Boolean(input.header && input.cookie && input.header !== input.cookie);
}
