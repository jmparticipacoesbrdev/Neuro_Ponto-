-- Migration 0002: Helpers RLS SECURITY DEFINER e politicas Multi-Tenant

CREATE OR REPLACE FUNCTION public.is_org_member(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.organization_members om
      JOIN public.organizations o ON o.id = om.organization_id
     WHERE om.organization_id = p_org_id
       AND om.user_id = (SELECT auth.uid())
       AND om.active = true
       AND o.active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.has_org_role(p_org_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.organization_members om
      JOIN public.organizations o ON o.id = om.organization_id
     WHERE om.organization_id = p_org_id
       AND om.user_id = (SELECT auth.uid())
       AND om.active = true
       AND o.active = true
       AND om.role = ANY(p_roles)
  );
$$;

REVOKE ALL ON FUNCTION public.is_org_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_org_member(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.has_org_role(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_org_role(uuid, text[]) TO authenticated;

-- ============================================================================
-- Habilitar e forcar RLS em 100% das tabelas multi-tenant
-- ============================================================================

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.companies FORCE ROW LEVEL SECURITY;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches FORCE ROW LEVEL SECURITY;

ALTER TABLE public.work_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_schedules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members FORCE ROW LEVEL SECURITY;

ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employees FORCE ROW LEVEL SECURITY;

-- ============================================================================
-- Politicas RLS
-- ============================================================================

-- organizations
CREATE POLICY organizations_select_member
  ON public.organizations
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(id));

CREATE POLICY organizations_update_owner_admin
  ON public.organizations
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(id, ARRAY['owner', 'admin']))
  WITH CHECK (public.has_org_role(id, ARRAY['owner', 'admin']));

-- companies
CREATE POLICY companies_select_member
  ON public.companies
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id));

CREATE POLICY companies_insert_admin_hr
  ON public.companies
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

CREATE POLICY companies_update_admin_hr
  ON public.companies
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

-- branches
CREATE POLICY branches_select_member
  ON public.branches
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id));

CREATE POLICY branches_insert_admin_hr
  ON public.branches
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

CREATE POLICY branches_update_admin_hr
  ON public.branches
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

-- work_schedules
CREATE POLICY work_schedules_select_member
  ON public.work_schedules
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id));

CREATE POLICY work_schedules_insert_admin_hr
  ON public.work_schedules
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

CREATE POLICY work_schedules_update_admin_hr
  ON public.work_schedules
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

-- organization_members
CREATE POLICY org_members_select_privileged_or_self
  ON public.organization_members
  FOR SELECT
  TO authenticated
  USING (
    public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])
    OR (user_id = (SELECT auth.uid()) AND active = true)
  );

CREATE POLICY org_members_insert_owner_admin
  ON public.organization_members
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY org_members_update_owner_admin
  ON public.organization_members
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin']));

-- employees
CREATE POLICY employees_select_privileged_or_self
  ON public.employees
  FOR SELECT
  TO authenticated
  USING (
    public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])
    OR (public.is_org_member(organization_id) AND user_id = (SELECT auth.uid()))
  );

CREATE POLICY employees_insert_admin_hr
  ON public.employees
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

CREATE POLICY employees_update_admin_hr
  ON public.employees
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));
