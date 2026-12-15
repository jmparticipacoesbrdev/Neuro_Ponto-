-- Migration 0004: Ajustes imutaveis (punch_adjustments) e Convites de ativacao (employee_invitations)

-- ============================================================================
-- 1. Tabela punch_adjustments (nunca altera time_punches — Portaria MTE 671)
-- ============================================================================

CREATE TABLE public.punch_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  adjustment_type text NOT NULL CHECK (adjustment_type IN ('INCLUDE_PUNCH', 'DISREGARD_PUNCH', 'EXCUSED_ABSENCE')),
  shift_date date NOT NULL,
  requested_punched_at timestamptz NULL,
  requested_punch_type text NULL CHECK (requested_punch_type IS NULL OR requested_punch_type IN ('IN', 'BREAK_OUT', 'BREAK_IN', 'OUT')),
  target_punch_id uuid NULL REFERENCES public.time_punches(id),
  excused_minutes integer NULL CHECK (excused_minutes IS NULL OR (excused_minutes > 0 AND excused_minutes <= 1440)),
  absence_category text NULL CHECK (absence_category IS NULL OR absence_category IN ('MEDICAL_CERTIFICATE', 'LEGAL_LEAVE', 'COMPANY_EXCUSED', 'OTHER')),
  reason text NOT NULL CHECK (char_length(trim(reason)) >= 10),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by_user_id uuid NULL REFERENCES auth.users(id),
  reviewed_at timestamptz NULL,
  review_note text NULL,
  CONSTRAINT punch_adjustments_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT punch_adjustments_payload_by_type_check
    CHECK (
      (
        adjustment_type = 'INCLUDE_PUNCH'
        AND requested_punched_at IS NOT NULL
        AND target_punch_id IS NULL
        AND excused_minutes IS NULL
        AND absence_category IS NULL
      )
      OR (
        adjustment_type = 'DISREGARD_PUNCH'
        AND target_punch_id IS NOT NULL
        AND requested_punched_at IS NULL
        AND requested_punch_type IS NULL
        AND excused_minutes IS NULL
        AND absence_category IS NULL
      )
      OR (
        adjustment_type = 'EXCUSED_ABSENCE'
        AND absence_category IS NOT NULL
        AND requested_punched_at IS NULL
        AND requested_punch_type IS NULL
        AND target_punch_id IS NULL
      )
    ),
  CONSTRAINT punch_adjustments_review_state_check
    CHECK (
      (status = 'PENDING' AND reviewed_by_user_id IS NULL AND reviewed_at IS NULL)
      OR (status = 'CANCELLED' AND reviewed_by_user_id IS NULL)
      OR (
        status IN ('APPROVED', 'REJECTED')
        AND reviewed_by_user_id IS NOT NULL
        AND reviewed_at IS NOT NULL
        AND (status <> 'REJECTED' OR char_length(trim(COALESCE(review_note, ''))) >= 5)
      )
    )
);

CREATE UNIQUE INDEX ux_punch_adjustments_active_disregard
  ON public.punch_adjustments (target_punch_id)
  WHERE adjustment_type = 'DISREGARD_PUNCH' AND status IN ('PENDING', 'APPROVED');

CREATE INDEX idx_punch_adjustments_org_status_date
  ON public.punch_adjustments (organization_id, status, shift_date DESC);

CREATE INDEX idx_punch_adjustments_emp_date
  ON public.punch_adjustments (employee_id, shift_date DESC);

ALTER TABLE public.punch_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.punch_adjustments FORCE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.punch_adjustments FROM anon, authenticated;

-- Imutabilidade de auditoria: DELETE sempre bloqueado; estados terminais sao imutaveis
CREATE OR REPLACE FUNCTION public.guard_punch_adjustments_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'punch_adjustments cannot be deleted for audit compliance'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN
      RAISE EXCEPTION 'ADJUSTMENT_IMMUTABLE: finalized adjustment cannot be modified'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_punch_adjustments_guard
  BEFORE UPDATE OR DELETE ON public.punch_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_punch_adjustments_immutability();

CREATE TRIGGER trg_punch_adjustments_no_truncate
  BEFORE TRUNCATE ON public.punch_adjustments
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_punch_adjustments_immutability();

-- Politicas de leitura RLS
CREATE POLICY punch_adjustments_select_privileged
  ON public.punch_adjustments
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

CREATE POLICY punch_adjustments_select_self
  ON public.punch_adjustments
  FOR SELECT
  TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = punch_adjustments.employee_id
         AND e.user_id = (SELECT auth.uid())
    )
  );

-- ============================================================================
-- RPC: request_punch_adjustment
-- ============================================================================

CREATE OR REPLACE FUNCTION public.request_punch_adjustment(
  p_adjustment_type text,
  p_shift_date date,
  p_reason text,
  p_organization_id uuid DEFAULT NULL,
  p_employee_id uuid DEFAULT NULL,
  p_requested_punched_at timestamptz DEFAULT NULL,
  p_requested_punch_type text DEFAULT NULL,
  p_target_punch_id uuid DEFAULT NULL,
  p_excused_minutes integer DEFAULT NULL,
  p_absence_category text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_emp record;
  v_match_count integer;
  v_target_punch record;
  v_adj_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR char_length(trim(p_reason)) < 10 THEN
    RAISE EXCEPTION 'INVALID_REASON: reason must be at least 10 characters'
      USING ERRCODE = '22023';
  END IF;

  IF p_adjustment_type = 'INCLUDE_PUNCH' AND p_requested_punched_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'FUTURE_PUNCH_NOT_ALLOWED: requested_punched_at cannot be in the future'
      USING ERRCODE = '22023';
  END IF;

  -- Caso 1: p_employee_id informado explicitamente -> pode ser o proprio colaborador OU gestor/RH da org
  IF p_employee_id IS NOT NULL THEN
    SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
      JOIN public.organizations o ON o.id = e.organization_id AND o.active = true
      JOIN public.companies c ON c.id = e.company_id AND c.active = true
     WHERE e.id = p_employee_id
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id);

    IF NOT FOUND OR NOT v_emp.active THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE: employee not found or inactive'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_emp.user_id IS DISTINCT FROM v_user_id THEN
      IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr', 'manager']) THEN
        RAISE EXCEPTION 'FORBIDDEN: cannot request adjustment for another employee'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NOT public.is_org_member(v_emp.organization_id) THEN
        RAISE EXCEPTION 'FORBIDDEN: inactive organization membership'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    -- Caso 2: auto-solicitacao derivando do auth.uid()
    SELECT count(*)
      INTO v_match_count
      FROM public.employees e
      JOIN public.organization_members om
        ON om.organization_id = e.organization_id
       AND om.user_id = e.user_id
       AND om.active = true
      JOIN public.organizations o ON o.id = e.organization_id AND o.active = true
      JOIN public.companies c ON c.id = e.company_id AND c.active = true
     WHERE e.user_id = v_user_id
       AND e.active = true
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id);

    IF v_match_count = 0 THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE: no active employee profile found'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_match_count > 1 THEN
      RAISE EXCEPTION 'AMBIGUOUS_EMPLOYMENT: multiple active employments found; specify p_organization_id or p_employee_id'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
      JOIN public.organization_members om
        ON om.organization_id = e.organization_id
       AND om.user_id = e.user_id
       AND om.active = true
      JOIN public.organizations o ON o.id = e.organization_id AND o.active = true
      JOIN public.companies c ON c.id = e.company_id AND c.active = true
     WHERE e.user_id = v_user_id
       AND e.active = true
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
     LIMIT 1;
  END IF;

  -- Se DISREGARD_PUNCH, garante que target_punch pertence exatamente ao mesmo colaborador/org
  IF p_adjustment_type = 'DISREGARD_PUNCH' THEN
    SELECT tp.id, tp.employee_id, tp.organization_id
      INTO v_target_punch
      FROM public.time_punches tp
     WHERE tp.id = p_target_punch_id;

    IF NOT FOUND OR v_target_punch.employee_id <> v_emp.id OR v_target_punch.organization_id <> v_emp.organization_id THEN
      RAISE EXCEPTION 'INVALID_TARGET_PUNCH: target punch does not belong to employee'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.punch_adjustments (
    organization_id,
    company_id,
    employee_id,
    adjustment_type,
    shift_date,
    requested_punched_at,
    requested_punch_type,
    target_punch_id,
    excused_minutes,
    absence_category,
    reason,
    status,
    requested_by_user_id
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.id,
    p_adjustment_type,
    p_shift_date,
    p_requested_punched_at,
    p_requested_punch_type,
    p_target_punch_id,
    p_excused_minutes,
    p_absence_category,
    trim(p_reason),
    'PENDING',
    v_user_id
  )
  RETURNING id INTO v_adj_id;

  RETURN jsonb_build_object(
    'id', v_adj_id,
    'organization_id', v_emp.organization_id,
    'employee_id', v_emp.id,
    'adjustment_type', p_adjustment_type,
    'shift_date', p_shift_date,
    'status', 'PENDING'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.request_punch_adjustment(text, date, text, uuid, uuid, timestamptz, text, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_punch_adjustment(text, date, text, uuid, uuid, timestamptz, text, uuid, integer, text) TO authenticated;

-- ============================================================================
-- RPC: review_punch_adjustment (segregacao de funcoes no Postgres)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.review_punch_adjustment(
  p_adjustment_id uuid,
  p_decision text,
  p_review_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_adj record;
  v_reviewer_role text;
  v_emp_user_id uuid;
  v_now timestamptz;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'INVALID_DECISION: decision must be APPROVED or REJECTED'
      USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'REJECTED' AND char_length(trim(COALESCE(p_review_note, ''))) < 5 THEN
    RAISE EXCEPTION 'REVIEW_NOTE_REQUIRED: rejection requires a review_note of at least 5 characters'
      USING ERRCODE = '22023';
  END IF;

  SELECT pa.*
    INTO v_adj
    FROM public.punch_adjustments pa
   WHERE pa.id = p_adjustment_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ADJUSTMENT_NOT_FOUND: adjustment does not exist'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT om.role
    INTO v_reviewer_role
    FROM public.organization_members om
    JOIN public.organizations o ON o.id = om.organization_id AND o.active = true
   WHERE om.organization_id = v_adj.organization_id
     AND om.user_id = v_user_id
     AND om.active = true;

  IF v_reviewer_role IS NULL OR v_reviewer_role NOT IN ('owner', 'admin', 'hr', 'manager') THEN
    RAISE EXCEPTION 'FORBIDDEN: insufficient role to review adjustments'
      USING ERRCODE = '42501';
  END IF;

  IF v_adj.status <> 'PENDING' THEN
    RAISE EXCEPTION 'ALREADY_REVIEWED: adjustment is already %', v_adj.status
      USING ERRCODE = 'P0001';
  END IF;

  SELECT e.user_id
    INTO v_emp_user_id
    FROM public.employees e
   WHERE e.id = v_adj.employee_id;

  -- Segregacao de funcoes: bloqueia auto-aprovacao no banco (excecao apenas para owner)
  IF v_emp_user_id = v_user_id AND v_reviewer_role <> 'owner' THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: users cannot review their own adjustment (except organization owner)'
      USING ERRCODE = '42501';
  END IF;

  v_now := now();

  UPDATE public.punch_adjustments
     SET status = p_decision,
         reviewed_by_user_id = v_user_id,
         reviewed_at = v_now,
         review_note = NULLIF(trim(COALESCE(p_review_note, '')), '')
   WHERE id = p_adjustment_id;

  RETURN jsonb_build_object(
    'id', p_adjustment_id,
    'status', p_decision,
    'reviewed_by_user_id', v_user_id,
    'reviewed_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.review_punch_adjustment(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_punch_adjustment(uuid, text, text) TO authenticated;

-- ============================================================================
-- RPC: cancel_punch_adjustment
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cancel_punch_adjustment(
  p_adjustment_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_adj record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  SELECT pa.*
    INTO v_adj
    FROM public.punch_adjustments pa
   WHERE pa.id = p_adjustment_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ADJUSTMENT_NOT_FOUND: adjustment does not exist'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_adj.requested_by_user_id <> v_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN: only the requester can cancel a pending adjustment'
      USING ERRCODE = '42501';
  END IF;

  IF v_adj.status <> 'PENDING' THEN
    RAISE EXCEPTION 'ALREADY_REVIEWED: adjustment is already %', v_adj.status
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.punch_adjustments
     SET status = 'CANCELLED'
   WHERE id = p_adjustment_id;

  RETURN jsonb_build_object(
    'id', p_adjustment_id,
    'status', 'CANCELLED'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_punch_adjustment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_punch_adjustment(uuid) TO authenticated;

-- ============================================================================
-- 2. Tabela employee_invitations (Pre-cadastro -> Ativacao sem service_role)
-- ============================================================================

CREATE TABLE public.employee_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  claimed_at timestamptz NULL,
  claimed_by_user_id uuid NULL REFERENCES auth.users(id),
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_invitations_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT employee_invitations_expiry_check
    CHECK (expires_at > created_at)
);

CREATE INDEX idx_employee_invitations_org_emp
  ON public.employee_invitations (organization_id, employee_id, created_at DESC);

ALTER TABLE public.employee_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_invitations FORCE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.employee_invitations FROM anon, authenticated;

CREATE POLICY employee_invitations_select_admin_hr
  ON public.employee_invitations
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

-- ============================================================================
-- RPC: create_employee_invitation
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_employee_invitation(
  p_employee_id uuid,
  p_expires_hours integer DEFAULT 72
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_emp record;
  v_token text;
  v_token_hash char(64);
  v_expires_at timestamptz;
  v_inv_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  IF p_expires_hours IS NULL OR p_expires_hours < 1 OR p_expires_hours > 720 THEN
    RAISE EXCEPTION 'INVALID_EXPIRY: expires_hours must be between 1 and 720'
      USING ERRCODE = '22023';
  END IF;

  SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active, e.full_name
    INTO v_emp
    FROM public.employees e
   WHERE e.id = p_employee_id
   FOR UPDATE;

  IF NOT FOUND OR NOT v_emp.active THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: employee not found or inactive'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN: only owner, admin or hr can create employee invitations'
      USING ERRCODE = '42501';
  END IF;

  IF v_emp.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'EMPLOYEE_ALREADY_LINKED: employee already has a linked user account'
      USING ERRCODE = 'P0001';
  END IF;

  -- Revoga convites pendentes anteriores do mesmo colaborador
  UPDATE public.employee_invitations
     SET revoked_at = now()
   WHERE employee_id = v_emp.id
     AND claimed_at IS NULL
     AND revoked_at IS NULL;

  v_token := encode(extensions.gen_random_bytes(18), 'hex');
  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex')::char(64);
  v_expires_at := now() + make_interval(hours => p_expires_hours);

  INSERT INTO public.employee_invitations (
    organization_id,
    company_id,
    employee_id,
    token_hash,
    expires_at,
    created_by_user_id
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.id,
    v_token_hash,
    v_expires_at,
    v_user_id
  )
  RETURNING id INTO v_inv_id;

  RETURN jsonb_build_object(
    'id', v_inv_id,
    'employee_id', v_emp.id,
    'employee_full_name', v_emp.full_name,
    'token', v_token,
    'expires_at', to_char(v_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_employee_invitation(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_employee_invitation(uuid, integer) TO authenticated;

-- ============================================================================
-- RPC: claim_employee_invitation (vincula auth.uid() conferindo token + CPF)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.claim_employee_invitation(
  p_token text,
  p_cpf text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_clean_token text;
  v_clean_cpf text;
  v_token_hash char(64);
  v_inv record;
  v_emp record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  v_clean_token := trim(COALESCE(p_token, ''));
  v_clean_cpf := regexp_replace(COALESCE(p_cpf, ''), '[^0-9]', '', 'g');

  IF v_clean_token = '' OR char_length(v_clean_cpf) <> 11 THEN
    RAISE EXCEPTION 'INVALID_INVITATION: invalid token or CPF'
      USING ERRCODE = '22023';
  END IF;

  v_token_hash := encode(extensions.digest(convert_to(v_clean_token, 'UTF8'), 'sha256'), 'hex')::char(64);

  SELECT inv.*
    INTO v_inv
    FROM public.employee_invitations inv
   WHERE inv.token_hash = v_token_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_INVALID: invitation not found'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_REVOKED: invitation was revoked'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_inv.claimed_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_CLAIMED: invitation was already used'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: invitation has expired'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT e.*
    INTO v_emp
    FROM public.employees e
   WHERE e.id = v_inv.employee_id
   FOR UPDATE;

  IF NOT FOUND OR NOT v_emp.active THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: employee profile is inactive'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_emp.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'EMPLOYEE_ALREADY_LINKED: employee already has a linked user'
      USING ERRCODE = 'P0001';
  END IF;

  -- Conferencia exata do CPF impede sequestro de convite se o link vazar
  IF trim(v_emp.cpf) <> v_clean_cpf THEN
    RAISE EXCEPTION 'CPF_MISMATCH: CPF does not match the invited employee'
      USING ERRCODE = '42501';
  END IF;

  -- Vincula user_id ao colaborador
  UPDATE public.employees
     SET user_id = v_user_id
   WHERE id = v_emp.id;

  -- Garante participacao na organizacao como employee (nunca rebaixa papel superior existente!)
  INSERT INTO public.organization_members (organization_id, user_id, role, active)
  VALUES (v_emp.organization_id, v_user_id, 'employee', true)
  ON CONFLICT (organization_id, user_id)
  DO UPDATE SET active = true;

  UPDATE public.employee_invitations
     SET claimed_at = now(),
         claimed_by_user_id = v_user_id
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'organization_id', v_emp.organization_id,
    'company_id', v_emp.company_id,
    'employee_id', v_emp.id,
    'employee_full_name', v_emp.full_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_employee_invitation(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_employee_invitation(text, text) TO authenticated;
