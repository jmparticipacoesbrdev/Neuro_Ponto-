-- Migration 0007: Modo Totem (QR TOTP + Kiosk CPF/PIN) e Biometria LGPD (Fase 3A)
-- Segue supabase-postgres-best-practices, tenant_permissions (0004) e provas HMAC via np_closure.signing_key (0002).

-- ============================================================================
-- 1. Dispositivos Totem por Filial (totem_devices)
-- ============================================================================

CREATE TABLE public.totem_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  device_key_hash char(64) NOT NULL UNIQUE,
  totp_secret_encrypted text NOT NULL,
  totp_step_seconds integer NOT NULL DEFAULT 30 CHECK (totp_step_seconds IN (15, 30)),
  active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NULL,
  created_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT totem_devices_branch_company_org_fk
    FOREIGN KEY (branch_id, company_id, organization_id)
    REFERENCES public.branches(id, company_id, organization_id),
  CONSTRAINT totem_devices_company_org_fk
    FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id)
);

CREATE INDEX idx_totem_devices_org_branch
  ON public.totem_devices (organization_id, branch_id);

CREATE INDEX idx_totem_devices_company
  ON public.totem_devices (company_id);

CREATE INDEX idx_totem_devices_created_by
  ON public.totem_devices (created_by_user_id);

ALTER TABLE public.totem_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.totem_devices FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.totem_devices FROM PUBLIC, anon, authenticated;
-- Apenas colunas nao-sensiveis podem ser lidas por gestores/RH; totp_secret_encrypted e device_key_hash nunca saem via SELECT!
GRANT SELECT (id, organization_id, company_id, branch_id, name, totp_step_seconds, active, last_seen_at, created_by_user_id, created_at)
  ON public.totem_devices TO authenticated;

CREATE POLICY totem_devices_select_privileged
  ON public.totem_devices
  FOR SELECT
  TO authenticated
  USING ((SELECT public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])));

-- ============================================================================
-- 2. Consentimentos Biometricos LGPD (biometric_consents — Art. 11 e 18 VI)
-- ============================================================================

CREATE TABLE public.biometric_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  term_version text NOT NULL CHECK (char_length(trim(term_version)) >= 2),
  term_text_hash char(64) NOT NULL CHECK (term_text_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'GRANTED' CHECK (status IN ('GRANTED', 'REVOKED')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by_user_id uuid NULL REFERENCES auth.users(id),
  granted_ip inet NULL,
  granted_user_agent text NULL,
  revoked_at timestamptz NULL,
  revoked_by_user_id uuid NULL REFERENCES auth.users(id),
  revocation_reason text NULL,
  CONSTRAINT biometric_consents_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT biometric_consents_state_check
    CHECK (
      (status = 'GRANTED' AND revoked_at IS NULL AND revoked_by_user_id IS NULL)
      OR (status = 'REVOKED' AND revoked_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX ux_biometric_consents_emp_active
  ON public.biometric_consents (employee_id)
  WHERE status = 'GRANTED';

CREATE INDEX idx_biometric_consents_org_emp
  ON public.biometric_consents (organization_id, employee_id, granted_at DESC);

CREATE INDEX idx_biometric_consents_company
  ON public.biometric_consents (company_id);

ALTER TABLE public.biometric_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.biometric_consents FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.biometric_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.biometric_consents TO authenticated;

CREATE POLICY biometric_consents_select_privileged
  ON public.biometric_consents
  FOR SELECT
  TO authenticated
  USING ((SELECT public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])));

CREATE POLICY biometric_consents_select_self
  ON public.biometric_consents
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.is_org_member(organization_id))
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = biometric_consents.employee_id
         AND e.user_id = (SELECT auth.uid())
         AND e.active = true
    )
  );

CREATE OR REPLACE FUNCTION public.guard_biometric_consents_audit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'biometric_consents cannot be deleted for LGPD audit proof'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'REVOKED' THEN
    RAISE EXCEPTION 'CONSENT_ALREADY_REVOKED: revoked consent record is immutable'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_biometric_consents_guard
  BEFORE UPDATE OR DELETE ON public.biometric_consents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_biometric_consents_audit();

CREATE TRIGGER trg_biometric_consents_no_truncate
  BEFORE TRUNCATE ON public.biometric_consents
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_biometric_consents_audit();

-- ============================================================================
-- 3. Templates Biometricos Criptografados (Somente Embeddings AES-256-GCM)
-- ============================================================================

CREATE TABLE public.employee_biometric_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL UNIQUE,
  consent_id uuid NOT NULL REFERENCES public.biometric_consents(id),
  embedding_ciphertext text NOT NULL,
  embedding_iv text NOT NULL,
  embedding_auth_tag text NOT NULL,
  embedding_dim integer NOT NULL CHECK (embedding_dim BETWEEN 64 AND 2048),
  model_version text NOT NULL CHECK (char_length(trim(model_version)) >= 2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_biometric_templates_emp_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id)
);

CREATE INDEX idx_biometric_templates_org
  ON public.employee_biometric_templates (organization_id);

CREATE INDEX idx_biometric_templates_consent
  ON public.employee_biometric_templates (consent_id);

ALTER TABLE public.employee_biometric_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_biometric_templates FORCE ROW LEVEL SECURITY;

-- Nenhum cliente le ou escreve embeddings diretamente (acesso somente via RPCs server-only)
REVOKE ALL ON public.employee_biometric_templates FROM PUBLIC, anon, authenticated;

-- Trigger LGPD: impossivel gravar template biometrico sem consentimento GRANTED ativo
CREATE OR REPLACE FUNCTION public.require_active_biometric_consent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.biometric_consents bc
     WHERE bc.id = NEW.consent_id
       AND bc.employee_id = NEW.employee_id
       AND bc.organization_id = NEW.organization_id
       AND bc.status = 'GRANTED'
  ) THEN
    RAISE EXCEPTION 'BIOMETRIC_CONSENT_REQUIRED: active LGPD biometric consent is mandatory'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_biometric_templates_require_consent
  BEFORE INSERT OR UPDATE ON public.employee_biometric_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.require_active_biometric_consent();

-- ============================================================================
-- 4. PIN Alternativo de 6 Digitos para Kiosk (sem tocar em public.employees)
-- ============================================================================

CREATE TABLE public.employee_totem_pins (
  employee_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  pin_hash text NOT NULL,
  updated_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_totem_pins_emp_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id)
);

CREATE INDEX idx_employee_totem_pins_org
  ON public.employee_totem_pins (organization_id);

ALTER TABLE public.employee_totem_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_totem_pins FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.employee_totem_pins FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. Evolucao retrocompativel de time_punches (mantem 100% append-only)
-- ============================================================================

ALTER TABLE public.time_punches
  ADD COLUMN IF NOT EXISTS totem_device_id uuid NULL REFERENCES public.totem_devices(id),
  ADD COLUMN IF NOT EXISTS verification_method text NOT NULL DEFAULT 'SESSION_GEO'
    CHECK (verification_method IN ('SESSION_GEO', 'TOTEM_QR_TOTP', 'TOTEM_PIN', 'TOTEM_BIOMETRIC'));

CREATE INDEX IF NOT EXISTS idx_time_punches_totem_device
  ON public.time_punches (totem_device_id)
  WHERE totem_device_id IS NOT NULL;

-- ============================================================================
-- 6. RPCs de Gestao de Totens (owner/admin/hr)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_totem_device(
  p_branch_id uuid,
  p_name text,
  p_device_key_hash text,
  p_totp_secret_encrypted text,
  p_totp_step_seconds integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_branch record;
  v_device_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required' USING ERRCODE = '42501';
  END IF;

  IF p_device_key_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_DEVICE_KEY_HASH' USING ERRCODE = '22023';
  END IF;

  SELECT b.id, b.company_id, b.organization_id, b.name, b.active
    INTO v_branch
    FROM public.branches b
   WHERE b.id = p_branch_id;

  IF NOT FOUND OR NOT v_branch.active THEN
    RAISE EXCEPTION 'BRANCH_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.has_org_role(v_branch.organization_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN: only owner, admin or hr can create totem devices' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.totem_devices (
    organization_id,
    company_id,
    branch_id,
    name,
    device_key_hash,
    totp_secret_encrypted,
    totp_step_seconds,
    created_by_user_id
  )
  VALUES (
    v_branch.organization_id,
    v_branch.company_id,
    v_branch.id,
    trim(p_name),
    p_device_key_hash::char(64),
    p_totp_secret_encrypted,
    p_totp_step_seconds,
    v_user_id
  )
  RETURNING id INTO v_device_id;

  RETURN jsonb_build_object(
    'id', v_device_id,
    'branch_id', v_branch.id,
    'branch_name', v_branch.name,
    'name', trim(p_name),
    'totp_step_seconds', p_totp_step_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_totem_device(p_device_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT organization_id INTO v_org_id FROM public.totem_devices WHERE id = p_device_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOTEM_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.has_org_role(v_org_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  UPDATE public.totem_devices SET active = false WHERE id = p_device_id;
  RETURN jsonb_build_object('id', p_device_id, 'active', false);
END;
$$;

-- ============================================================================
-- 7. RPCs de Consentimento LGPD, Enrollment Biometrico e PIN
-- ============================================================================

CREATE OR REPLACE FUNCTION public.grant_biometric_consent(
  p_term_version text,
  p_term_text_hash text,
  p_organization_id uuid DEFAULT NULL,
  p_employee_id uuid DEFAULT NULL,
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
  v_emp record;
  v_existing_id uuid;
  v_consent_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF p_employee_id IS NOT NULL THEN
    SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
     WHERE e.id = p_employee_id
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id);

    IF NOT FOUND OR NOT v_emp.active THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE' USING ERRCODE = 'P0001';
    END IF;

    IF v_emp.user_id IS DISTINCT FROM v_user_id THEN
      IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr']) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
      END IF;
    ELSIF NOT public.is_org_member(v_emp.organization_id) THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
     WHERE e.user_id = v_user_id
       AND e.active = true
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
       AND public.is_org_member(e.organization_id)
     LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('biometric:' || v_emp.id::text, 0));

  SELECT id INTO v_existing_id
    FROM public.biometric_consents
   WHERE employee_id = v_emp.id AND status = 'GRANTED';

  IF v_existing_id IS NOT NULL THEN
    RETURN jsonb_build_object('id', v_existing_id, 'status', 'GRANTED', 'already_active', true);
  END IF;

  INSERT INTO public.biometric_consents (
    organization_id,
    company_id,
    employee_id,
    term_version,
    term_text_hash,
    status,
    granted_by_user_id,
    granted_ip,
    granted_user_agent
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.id,
    trim(p_term_version),
    p_term_text_hash::char(64),
    'GRANTED',
    v_user_id,
    p_ip_address,
    left(COALESCE(p_user_agent, ''), 500)
  )
  RETURNING id INTO v_consent_id;

  RETURN jsonb_build_object('id', v_consent_id, 'status', 'GRANTED', 'already_active', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_biometric_consent(
  p_reason text DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_employee_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_emp record;
  v_revoked_count integer;
  v_templates_deleted integer;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF p_employee_id IS NOT NULL THEN
    SELECT e.id, e.organization_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
     WHERE e.id = p_employee_id
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;

    IF v_emp.user_id IS DISTINCT FROM v_user_id THEN
      IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr']) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    SELECT e.id, e.organization_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
     WHERE e.user_id = v_user_id
       AND e.active = true
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
     LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('biometric:' || v_emp.id::text, 0));

  -- LGPD Art. 18 VI: eliminacao fisica imediata do template biometrico na mesma transacao
  DELETE FROM public.employee_biometric_templates
   WHERE employee_id = v_emp.id;
  GET DIAGNOSTICS v_templates_deleted = ROW_COUNT;

  UPDATE public.biometric_consents
     SET status = 'REVOKED',
         revoked_at = now(),
         revoked_by_user_id = v_user_id,
         revocation_reason = NULLIF(trim(COALESCE(p_reason, '')), '')
   WHERE employee_id = v_emp.id
     AND status = 'GRANTED';
  GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'employee_id', v_emp.id,
    'consents_revoked', v_revoked_count,
    'templates_deleted', v_templates_deleted
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.enroll_biometric_template(
  p_employee_id uuid,
  p_embedding_ciphertext text,
  p_embedding_iv text,
  p_embedding_auth_tag text,
  p_embedding_dim integer,
  p_model_version text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_emp record;
  v_consent_id uuid;
  v_template_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active
    INTO v_emp
    FROM public.employees e
   WHERE e.id = p_employee_id;

  IF NOT FOUND OR NOT v_emp.active THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE' USING ERRCODE = 'P0001';
  END IF;

  IF v_emp.user_id IS DISTINCT FROM v_user_id THEN
    IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr']) THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  ELSIF NOT public.is_org_member(v_emp.organization_id) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('biometric:' || v_emp.id::text, 0));

  SELECT id INTO v_consent_id
    FROM public.biometric_consents
   WHERE employee_id = v_emp.id AND status = 'GRANTED';

  IF v_consent_id IS NULL THEN
    RAISE EXCEPTION 'BIOMETRIC_CONSENT_REQUIRED: active LGPD consent must be granted before enrolling biometric template'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.employee_biometric_templates (
    organization_id,
    company_id,
    employee_id,
    consent_id,
    embedding_ciphertext,
    embedding_iv,
    embedding_auth_tag,
    embedding_dim,
    model_version
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.id,
    v_consent_id,
    p_embedding_ciphertext,
    p_embedding_iv,
    p_embedding_auth_tag,
    p_embedding_dim,
    trim(p_model_version)
  )
  ON CONFLICT (employee_id)
  DO UPDATE SET
    consent_id = excluded.consent_id,
    embedding_ciphertext = excluded.embedding_ciphertext,
    embedding_iv = excluded.embedding_iv,
    embedding_auth_tag = excluded.embedding_auth_tag,
    embedding_dim = excluded.embedding_dim,
    model_version = excluded.model_version,
    updated_at = now()
  RETURNING id INTO v_template_id;

  RETURN jsonb_build_object(
    'id', v_template_id,
    'employee_id', v_emp.id,
    'consent_id', v_consent_id,
    'embedding_dim', p_embedding_dim
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_employee_totem_pin(
  p_pin_hash text,
  p_organization_id uuid DEFAULT NULL,
  p_employee_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_emp record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;

  IF p_pin_hash IS NULL OR char_length(trim(p_pin_hash)) < 32 THEN
    RAISE EXCEPTION 'INVALID_PIN_HASH' USING ERRCODE = '22023';
  END IF;

  IF p_employee_id IS NOT NULL THEN
    SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
     WHERE e.id = p_employee_id
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id);

    IF NOT FOUND OR NOT v_emp.active THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE' USING ERRCODE = 'P0001';
    END IF;

    IF v_emp.user_id IS DISTINCT FROM v_user_id THEN
      IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr']) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
      END IF;
    ELSIF NOT public.is_org_member(v_emp.organization_id) THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT e.id, e.organization_id, e.company_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
     WHERE e.user_id = v_user_id
       AND e.active = true
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
       AND public.is_org_member(e.organization_id)
     LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.employee_totem_pins (
    employee_id, organization_id, company_id, pin_hash, updated_by_user_id, updated_at
  )
  VALUES (
    v_emp.id, v_emp.organization_id, v_emp.company_id, p_pin_hash, v_user_id, now()
  )
  ON CONFLICT (employee_id)
  DO UPDATE SET
    pin_hash = excluded.pin_hash,
    updated_by_user_id = excluded.updated_by_user_id,
    updated_at = now();

  RETURN jsonb_build_object('employee_id', v_emp.id, 'pin_configured', true);
END;
$$;

-- ============================================================================
-- 8. RPCs Server-Proof (HMAC via np_closure.signing_key — ZERO service_role!)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resolve_totem_device_for_server(
  p_device_key_hash text,
  p_proof text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_expected text;
  v_dev record;
BEGIN
  SELECT encode(
    extensions.hmac(convert_to('totem-device-v1|' || COALESCE(p_device_key_hash, ''), 'UTF8'), secret, 'sha256'),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_TOTEM_PROOF' USING ERRCODE = '42501';
  END IF;

  SELECT
    d.id, d.organization_id, d.company_id, d.branch_id, d.name,
    d.totp_secret_encrypted, d.totp_step_seconds, d.active,
    b.name AS branch_name, b.timezone AS branch_timezone,
    c.legal_name AS company_legal_name, c.cnpj AS company_cnpj
    INTO v_dev
    FROM public.totem_devices d
    JOIN public.branches b ON b.id = d.branch_id AND b.active = true
    JOIN public.companies c ON c.id = d.company_id AND c.active = true
    JOIN public.organizations o ON o.id = d.organization_id AND o.active = true
   WHERE d.device_key_hash = p_device_key_hash::char(64)
     AND d.active = true;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE public.totem_devices SET last_seen_at = now() WHERE id = v_dev.id;

  RETURN jsonb_build_object(
    'id', v_dev.id,
    'organization_id', v_dev.organization_id,
    'company_id', v_dev.company_id,
    'company_legal_name', v_dev.company_legal_name,
    'company_cnpj', trim(v_dev.company_cnpj),
    'branch_id', v_dev.branch_id,
    'branch_name', v_dev.branch_name,
    'branch_timezone', v_dev.branch_timezone,
    'name', v_dev.name,
    'totp_secret_encrypted', v_dev.totp_secret_encrypted,
    'totp_step_seconds', v_dev.totp_step_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_totem_by_id_for_server(
  p_device_id uuid,
  p_proof text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_expected text;
  v_dev record;
BEGIN
  SELECT encode(
    extensions.hmac(convert_to('totem-id-v1|' || COALESCE(p_device_id::text, ''), 'UTF8'), secret, 'sha256'),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_TOTEM_PROOF' USING ERRCODE = '42501';
  END IF;

  SELECT
    d.id, d.organization_id, d.company_id, d.branch_id, d.name,
    d.totp_secret_encrypted, d.totp_step_seconds
    INTO v_dev
    FROM public.totem_devices d
    JOIN public.branches b ON b.id = d.branch_id AND b.active = true
    JOIN public.companies c ON c.id = d.company_id AND c.active = true
    JOIN public.organizations o ON o.id = d.organization_id AND o.active = true
   WHERE d.id = p_device_id
     AND d.active = true;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'id', v_dev.id,
    'organization_id', v_dev.organization_id,
    'company_id', v_dev.company_id,
    'branch_id', v_dev.branch_id,
    'name', v_dev.name,
    'totp_secret_encrypted', v_dev.totp_secret_encrypted,
    'totp_step_seconds', v_dev.totp_step_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_kiosk_employee_credentials(
  p_device_id uuid,
  p_cpf text,
  p_proof text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_expected text;
  v_clean_cpf text;
  v_dev record;
  v_emp record;
  v_pin_hash text;
  v_tpl record;
BEGIN
  v_clean_cpf := regexp_replace(COALESCE(p_cpf, ''), '[^0-9]', '', 'g');

  SELECT encode(
    extensions.hmac(
      convert_to('totem-creds-v1|' || COALESCE(p_device_id::text, '') || '|' || v_clean_cpf, 'UTF8'),
      secret,
      'sha256'
    ),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_TOTEM_PROOF' USING ERRCODE = '42501';
  END IF;

  SELECT id, organization_id, company_id, branch_id
    INTO v_dev
    FROM public.totem_devices
   WHERE id = p_device_id AND active = true;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT e.id, e.full_name, trim(e.cpf) AS cpf, e.branch_id
    INTO v_emp
    FROM public.employees e
   WHERE e.company_id = v_dev.company_id
     AND e.organization_id = v_dev.organization_id
     AND e.cpf = v_clean_cpf::char(11)
     AND e.active = true;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT pin_hash INTO v_pin_hash FROM public.employee_totem_pins WHERE employee_id = v_emp.id;

  SELECT
    t.embedding_ciphertext,
    t.embedding_iv,
    t.embedding_auth_tag,
    t.embedding_dim,
    t.model_version
    INTO v_tpl
    FROM public.employee_biometric_templates t
    JOIN public.biometric_consents c ON c.id = t.consent_id AND c.status = 'GRANTED'
   WHERE t.employee_id = v_emp.id;

  RETURN jsonb_build_object(
    'employee_id', v_emp.id,
    'employee_full_name', v_emp.full_name,
    'employee_cpf', v_emp.cpf,
    'pin_hash', v_pin_hash,
    'biometric_template', CASE WHEN v_tpl.embedding_ciphertext IS NOT NULL THEN jsonb_build_object(
      'ciphertext', v_tpl.embedding_ciphertext,
      'iv', v_tpl.embedding_iv,
      'auth_tag', v_tpl.embedding_auth_tag,
      'dim', v_tpl.embedding_dim,
      'model_version', v_tpl.model_version
    ) ELSE NULL END
  );
END;
$$;

-- RPC Atomica: register_totem_punch (exige prova HMAC server-only; suporta user_id = NULL)
CREATE OR REPLACE FUNCTION public.register_totem_punch(
  p_totem_device_id uuid,
  p_employee_id uuid,
  p_idempotency_key uuid,
  p_verification_method text,
  p_proof text,
  p_punch_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_expected text;
  v_dev record;
  v_emp record;
  v_existing record;
  v_last_punched_at timestamptz;
  v_nsr bigint;
  v_now timestamptz;
  v_hash char(64);
  v_punch_id uuid;
BEGIN
  IF p_verification_method NOT IN ('TOTEM_QR_TOTP', 'TOTEM_PIN', 'TOTEM_BIOMETRIC') THEN
    RAISE EXCEPTION 'INVALID_VERIFICATION_METHOD' USING ERRCODE = '22023';
  END IF;

  IF p_punch_type IS NOT NULL AND p_punch_type NOT IN ('IN', 'BREAK_OUT', 'BREAK_IN', 'OUT') THEN
    RAISE EXCEPTION 'INVALID_PUNCH_TYPE' USING ERRCODE = '22023';
  END IF;

  -- Prova HMAC obrigatoria (impede chamada direta via PostgREST sem validacao TOTP/PIN/Biometria no servidor)
  SELECT encode(
    extensions.hmac(
      convert_to(
        'totem-punch-v1|' || p_totem_device_id::text || '|' || p_employee_id::text || '|' ||
        p_idempotency_key::text || '|' || p_verification_method,
        'UTF8'
      ),
      secret,
      'sha256'
    ),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_TOTEM_PROOF: server verification proof required' USING ERRCODE = '42501';
  END IF;

  SELECT
    d.id, d.organization_id, d.company_id, d.branch_id,
    b.name AS branch_name, b.timezone AS branch_timezone,
    c.legal_name AS company_legal_name, c.cnpj AS company_cnpj
    INTO v_dev
    FROM public.totem_devices d
    JOIN public.branches b ON b.id = d.branch_id AND b.active = true
    JOIN public.companies c ON c.id = d.company_id AND c.active = true
    JOIN public.organizations o ON o.id = d.organization_id AND o.active = true
   WHERE d.id = p_totem_device_id
     AND d.active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOTEM_INACTIVE: totem device not found or inactive' USING ERRCODE = 'P0001';
  END IF;

  SELECT e.id, e.full_name, trim(e.cpf) AS cpf, e.company_id, e.organization_id, e.active
    INTO v_emp
    FROM public.employees e
   WHERE e.id = p_employee_id
     AND e.company_id = v_dev.company_id
     AND e.organization_id = v_dev.organization_id
     AND e.active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: employee does not belong to totem company or is inactive'
      USING ERRCODE = 'P0001';
  END IF;

  -- Serializa requisicoes concorrentes do mesmo colaborador
  PERFORM pg_advisory_xact_lock(hashtextextended(v_emp.id::text, 0));

  -- 1. Idempotencia
  SELECT tp.* INTO v_existing
    FROM public.time_punches tp
   WHERE tp.employee_id = v_emp.id
     AND tp.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'organization_id', v_existing.organization_id,
      'company_id', v_existing.company_id,
      'company_legal_name', v_dev.company_legal_name,
      'company_cnpj', trim(v_dev.company_cnpj),
      'branch_id', v_existing.branch_id,
      'branch_name', v_dev.branch_name,
      'branch_timezone', v_dev.branch_timezone,
      'employee_id', v_existing.employee_id,
      'employee_full_name', v_emp.full_name,
      'employee_cpf', v_emp.cpf,
      'nsr', v_existing.nsr,
      'punched_at', to_char(v_existing.punched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'punch_type', v_existing.punch_type,
      'source', v_existing.source,
      'verification_method', v_existing.verification_method,
      'totem_device_id', v_existing.totem_device_id,
      'geofence_mode_applied', v_existing.geofence_mode_applied,
      'geofence_status', v_existing.geofence_status,
      'distance_meters', v_existing.distance_meters,
      'integrity_hash', trim(v_existing.integrity_hash),
      'idempotent_replay', true
    );
  END IF;

  -- 2. Debounce 60s
  SELECT max(tp.punched_at) INTO v_last_punched_at
    FROM public.time_punches tp
   WHERE tp.employee_id = v_emp.id;

  IF v_last_punched_at IS NOT NULL AND (now() - v_last_punched_at) < interval '60 seconds' THEN
    RAISE EXCEPTION 'PUNCH_TOO_SOON: minimum 60 seconds interval between punches' USING ERRCODE = 'P0001';
  END IF;

  -- 3. NSR atomico sem buracos por CNPJ
  UPDATE public.company_nsr_counters
     SET last_nsr = last_nsr + 1,
         updated_at = now()
   WHERE company_id = v_dev.company_id
  RETURNING last_nsr INTO v_nsr;

  v_now := now();
  v_hash := public.compute_punch_integrity_hash(
    v_dev.organization_id,
    v_dev.company_id,
    v_nsr,
    v_emp.id,
    v_emp.cpf,
    v_now,
    p_punch_type,
    'INSIDE'
  );

  INSERT INTO public.time_punches (
    organization_id,
    company_id,
    branch_id,
    employee_id,
    nsr,
    punched_at,
    punch_type,
    source,
    idempotency_key,
    geofence_mode_applied,
    geofence_status,
    distance_meters,
    integrity_hash,
    totem_device_id,
    verification_method
  )
  VALUES (
    v_dev.organization_id,
    v_dev.company_id,
    v_dev.branch_id,
    v_emp.id,
    v_nsr,
    v_now,
    p_punch_type,
    'TOTEM',
    p_idempotency_key,
    'NONE',
    'INSIDE',
    0,
    v_hash,
    v_dev.id,
    p_verification_method
  )
  RETURNING id INTO v_punch_id;

  UPDATE public.totem_devices SET last_seen_at = v_now WHERE id = v_dev.id;

  RETURN jsonb_build_object(
    'id', v_punch_id,
    'organization_id', v_dev.organization_id,
    'company_id', v_dev.company_id,
    'company_legal_name', v_dev.company_legal_name,
    'company_cnpj', trim(v_dev.company_cnpj),
    'branch_id', v_dev.branch_id,
    'branch_name', v_dev.branch_name,
    'branch_timezone', v_dev.branch_timezone,
    'employee_id', v_emp.id,
    'employee_full_name', v_emp.full_name,
    'employee_cpf', v_emp.cpf,
    'nsr', v_nsr,
    'punched_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'punch_type', p_punch_type,
    'source', 'TOTEM',
    'verification_method', p_verification_method,
    'totem_device_id', v_dev.id,
    'geofence_mode_applied', 'NONE',
    'geofence_status', 'INSIDE',
    'distance_meters', 0,
    'integrity_hash', trim(v_hash),
    'idempotent_replay', false
  );
END;
$$;

-- Permissoes estritas nas RPCs da Fase 3A
REVOKE ALL ON FUNCTION public.create_totem_device(uuid, text, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_totem_device(uuid, text, text, text, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.revoke_totem_device(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_totem_device(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.grant_biometric_consent(text, text, uuid, uuid, inet, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_biometric_consent(text, text, uuid, uuid, inet, text) TO authenticated;

REVOKE ALL ON FUNCTION public.revoke_biometric_consent(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_biometric_consent(text, uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.enroll_biometric_template(uuid, text, text, text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enroll_biometric_template(uuid, text, text, text, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.set_employee_totem_pin(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_employee_totem_pin(text, uuid, uuid) TO authenticated;

-- RPCs protegidas por prova HMAC server-only (callable via anon/authenticated SOMENTE com prova valida assinada pelo servidor)
REVOKE ALL ON FUNCTION public.resolve_totem_device_for_server(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_totem_device_for_server(text, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.resolve_totem_by_id_for_server(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_totem_by_id_for_server(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.resolve_kiosk_employee_credentials(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_kiosk_employee_credentials(uuid, text, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.register_totem_punch(uuid, uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_totem_punch(uuid, uuid, uuid, text, text, text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
