-- Migration 0008: Mural de Avisos Corporativos com Confirmacao de Leitura Imutavel (Fase 3B)
-- Segue supabase-postgres-best-practices e tenant_permissions (0004).

-- ============================================================================
-- 1. Avisos Corporativos (notices)
-- ============================================================================

CREATE TABLE public.notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  company_id uuid NULL,
  branch_id uuid NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 160),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 5 AND 4000),
  priority text NOT NULL DEFAULT 'INFO' CHECK (priority IN ('INFO', 'IMPORTANT', 'URGENT')),
  requires_ack boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  published_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  archived_at timestamptz NULL,
  archived_by_user_id uuid NULL REFERENCES auth.users(id),
  CONSTRAINT notices_scope_check
    CHECK (branch_id IS NULL OR company_id IS NOT NULL),
  CONSTRAINT notices_expiry_check
    CHECK (expires_at IS NULL OR expires_at > published_at),
  CONSTRAINT notices_company_org_fk
    FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id),
  CONSTRAINT notices_branch_company_org_fk
    FOREIGN KEY (branch_id, company_id, organization_id)
    REFERENCES public.branches(id, company_id, organization_id)
);

CREATE INDEX idx_notices_org_active_published
  ON public.notices (organization_id, active, published_at DESC);

CREATE INDEX idx_notices_company
  ON public.notices (company_id)
  WHERE company_id IS NOT NULL;

CREATE INDEX idx_notices_branch
  ON public.notices (branch_id)
  WHERE branch_id IS NOT NULL;

CREATE INDEX idx_notices_created_by
  ON public.notices (created_by_user_id);

ALTER TABLE public.notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notices FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.notices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.notices TO authenticated;

CREATE POLICY notices_select_privileged
  ON public.notices
  FOR SELECT
  TO authenticated
  USING ((SELECT public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])));

CREATE POLICY notices_select_employee_scoped
  ON public.notices
  FOR SELECT
  TO authenticated
  USING (
    active = true
    AND (expires_at IS NULL OR expires_at > now())
    AND (SELECT public.is_org_member(organization_id))
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.organization_id = notices.organization_id
         AND e.user_id = (SELECT auth.uid())
         AND e.active = true
         AND (notices.company_id IS NULL OR notices.company_id = e.company_id)
         AND (notices.branch_id IS NULL OR notices.branch_id = e.branch_id)
    )
  );

-- ============================================================================
-- 2. Confirmacoes de Leitura Imutaveis (notice_acknowledgments — append-only)
-- ============================================================================

CREATE TABLE public.notice_acknowledgments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  acknowledged_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_ip inet NULL,
  acknowledged_user_agent text NULL,
  CONSTRAINT notice_acknowledgments_notice_fk
    FOREIGN KEY (notice_id) REFERENCES public.notices(id),
  CONSTRAINT notice_acknowledgments_emp_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT notice_acknowledgments_unique_emp
    UNIQUE (notice_id, employee_id)
);

CREATE INDEX idx_notice_acks_org_notice
  ON public.notice_acknowledgments (organization_id, notice_id);

CREATE INDEX idx_notice_acks_emp
  ON public.notice_acknowledgments (employee_id);

CREATE INDEX idx_notice_acks_company
  ON public.notice_acknowledgments (company_id);

ALTER TABLE public.notice_acknowledgments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notice_acknowledgments FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.notice_acknowledgments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.notice_acknowledgments TO authenticated;

CREATE POLICY notice_acks_select_privileged
  ON public.notice_acknowledgments
  FOR SELECT
  TO authenticated
  USING ((SELECT public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])));

CREATE POLICY notice_acks_select_self
  ON public.notice_acknowledgments
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.is_org_member(organization_id))
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = notice_acknowledgments.employee_id
         AND e.user_id = (SELECT auth.uid())
         AND e.active = true
    )
  );

CREATE OR REPLACE FUNCTION public.guard_notice_acks_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'notice_acknowledgments is append-only and cannot be modified or deleted'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_notice_acks_immutable
  BEFORE UPDATE OR DELETE ON public.notice_acknowledgments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_notice_acks_immutable();

CREATE TRIGGER trg_notice_acks_no_truncate
  BEFORE TRUNCATE ON public.notice_acknowledgments
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_notice_acks_immutable();

-- ============================================================================
-- 3. RPCs de Gestao e Confirmacao de Leitura (zero service_role)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_notice(
  p_organization_id uuid,
  p_title text,
  p_body text,
  p_priority text DEFAULT 'INFO',
  p_requires_ack boolean DEFAULT true,
  p_company_id uuid DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_expires_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_company_id uuid;
  v_branch record;
  v_notice_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF NOT public.has_org_role(p_organization_id, ARRAY['owner', 'admin', 'hr', 'manager']) THEN
    RAISE EXCEPTION 'FORBIDDEN: only privileged members can publish notices' USING ERRCODE = '42501';
  END IF;

  IF p_priority NOT IN ('INFO', 'IMPORTANT', 'URGENT') THEN
    RAISE EXCEPTION 'INVALID_PRIORITY' USING ERRCODE = '22023';
  END IF;

  v_company_id := p_company_id;

  IF p_branch_id IS NOT NULL THEN
    SELECT b.id, b.company_id, b.organization_id, b.active
      INTO v_branch
      FROM public.branches b
     WHERE b.id = p_branch_id
       AND b.organization_id = p_organization_id
       AND b.active = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'BRANCH_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;

    IF v_company_id IS NOT NULL AND v_company_id <> v_branch.company_id THEN
      RAISE EXCEPTION 'BRANCH_COMPANY_MISMATCH' USING ERRCODE = '22023';
    END IF;

    v_company_id := v_branch.company_id;
  ELSIF v_company_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.companies c
       WHERE c.id = v_company_id
         AND c.organization_id = p_organization_id
         AND c.active = true
    ) THEN
      RAISE EXCEPTION 'COMPANY_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.notices (
    organization_id,
    company_id,
    branch_id,
    title,
    body,
    priority,
    requires_ack,
    expires_at,
    created_by_user_id
  )
  VALUES (
    p_organization_id,
    v_company_id,
    p_branch_id,
    trim(p_title),
    trim(p_body),
    p_priority,
    p_requires_ack,
    p_expires_at,
    v_user_id
  )
  RETURNING id INTO v_notice_id;

  RETURN jsonb_build_object(
    'id', v_notice_id,
    'organization_id', p_organization_id,
    'company_id', v_company_id,
    'branch_id', p_branch_id,
    'priority', p_priority,
    'requires_ack', p_requires_ack
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.archive_notice(p_notice_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_org_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT organization_id INTO v_org_id
    FROM public.notices
   WHERE id = p_notice_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOTICE_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.has_org_role(v_org_id, ARRAY['owner', 'admin', 'hr', 'manager']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  UPDATE public.notices
     SET active = false,
         archived_at = now(),
         archived_by_user_id = v_user_id
   WHERE id = p_notice_id;

  RETURN jsonb_build_object('id', p_notice_id, 'active', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.acknowledge_notice(
  p_notice_id uuid,
  p_ip_address inet DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_notice record;
  v_emp record;
  v_existing_id uuid;
  v_ack_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT id, organization_id, company_id, branch_id, active, expires_at
    INTO v_notice
    FROM public.notices
   WHERE id = p_notice_id;

  IF NOT FOUND OR NOT v_notice.active OR (v_notice.expires_at IS NOT NULL AND v_notice.expires_at <= now()) THEN
    RAISE EXCEPTION 'NOTICE_NOT_AVAILABLE' USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.is_org_member(v_notice.organization_id) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT e.id, e.company_id, e.branch_id
    INTO v_emp
    FROM public.employees e
   WHERE e.organization_id = v_notice.organization_id
     AND e.user_id = v_user_id
     AND e.active = true
     AND (v_notice.company_id IS NULL OR e.company_id = v_notice.company_id)
     AND (v_notice.branch_id IS NULL OR e.branch_id = v_notice.branch_id)
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOTICE_OUT_OF_SCOPE: employee does not match notice target scope'
      USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_existing_id
    FROM public.notice_acknowledgments
   WHERE notice_id = v_notice.id
     AND employee_id = v_emp.id;

  IF v_existing_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'id', v_existing_id,
      'notice_id', v_notice.id,
      'employee_id', v_emp.id,
      'already_acknowledged', true
    );
  END IF;

  INSERT INTO public.notice_acknowledgments (
    notice_id,
    organization_id,
    company_id,
    employee_id,
    acknowledged_by_user_id,
    acknowledged_ip,
    acknowledged_user_agent
  )
  VALUES (
    v_notice.id,
    v_notice.organization_id,
    v_emp.company_id,
    v_emp.id,
    v_user_id,
    p_ip_address,
    left(COALESCE(p_user_agent, ''), 500)
  )
  RETURNING id INTO v_ack_id;

  RETURN jsonb_build_object(
    'id', v_ack_id,
    'notice_id', v_notice.id,
    'employee_id', v_emp.id,
    'already_acknowledged', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_notice(uuid, text, text, text, boolean, uuid, uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_notice(uuid, text, text, text, boolean, uuid, uuid, timestamptz) TO authenticated;

REVOKE ALL ON FUNCTION public.archive_notice(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.archive_notice(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.acknowledge_notice(uuid, inet, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_notice(uuid, inet, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
