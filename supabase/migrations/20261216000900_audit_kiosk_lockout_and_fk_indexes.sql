-- Migration 0009 (Fase 3C — Auditoria final)
-- 1. Bloqueio progressivo contra força bruta de PIN/biometria no kiosk (CPF + PIN de 6 dígitos):
--    5 falhas em 15 min por colaborador ou 20 por dispositivo => bloqueio de 15 min.
--    Estado compartilhado no Postgres (vale para todas as instâncias do Next.js).
-- 2. Índices de FKs usadas em joins/consultas que estavam sem índice.

-- =====================================================================
-- 1. Estado de bloqueio do kiosk (privado: só RPCs SECURITY DEFINER com prova HMAC)
-- =====================================================================
CREATE TABLE public.kiosk_credential_lockouts (
  scope text NOT NULL CHECK (scope IN ('EMPLOYEE', 'DEVICE')),
  subject_id uuid NOT NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, subject_id)
);

CREATE INDEX idx_kiosk_lockouts_org ON public.kiosk_credential_lockouts (organization_id);

ALTER TABLE public.kiosk_credential_lockouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kiosk_credential_lockouts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.kiosk_credential_lockouts FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.kiosk_credential_lockouts IS
  'Contador de falhas de PIN/biometria do kiosk por colaborador e por dispositivo (janela de 15 min).';

-- Incrementa o contador de um sujeito e devolve locked_until (NULL se ainda liberado).
CREATE OR REPLACE FUNCTION public.np_kiosk_bump_failure(
  p_scope text,
  p_subject_id uuid,
  p_organization_id uuid,
  p_max_failures integer
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window constant interval := interval '15 minutes';
  v_row public.kiosk_credential_lockouts;
BEGIN
  INSERT INTO public.kiosk_credential_lockouts AS l
    (scope, subject_id, organization_id, failed_count, window_started_at)
  VALUES (p_scope, p_subject_id, p_organization_id, 1, now())
  ON CONFLICT (scope, subject_id) DO UPDATE
    SET failed_count = CASE
          WHEN l.window_started_at < now() - v_window THEN 1
          ELSE l.failed_count + 1
        END,
        window_started_at = CASE
          WHEN l.window_started_at < now() - v_window THEN now()
          ELSE l.window_started_at
        END,
        locked_until = CASE
          WHEN l.window_started_at < now() - v_window THEN NULL
          ELSE l.locked_until
        END,
        updated_at = now()
  RETURNING * INTO v_row;

  IF v_row.failed_count >= p_max_failures
     AND (v_row.locked_until IS NULL OR v_row.locked_until < now()) THEN
    UPDATE public.kiosk_credential_lockouts
       SET locked_until = now() + v_window, updated_at = now()
     WHERE scope = p_scope AND subject_id = p_subject_id
    RETURNING * INTO v_row;
  END IF;

  RETURN CASE WHEN v_row.locked_until > now() THEN v_row.locked_until ELSE NULL END;
END;
$$;

REVOKE ALL ON FUNCTION public.np_kiosk_bump_failure(text, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.np_kiosk_is_locked(p_scope text, p_subject_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.kiosk_credential_lockouts
     WHERE scope = p_scope AND subject_id = p_subject_id AND locked_until > now()
  );
$$;

REVOKE ALL ON FUNCTION public.np_kiosk_is_locked(text, uuid) FROM PUBLIC, anon, authenticated;

-- RPC chamada pelo servidor (cliente anon do kiosk) após PIN/biometria inválidos ou CPF desconhecido.
-- Prova: HMAC-SHA256('totem-fail-v1|<device_id>|<cpf>', np_closure.signing_key).
CREATE OR REPLACE FUNCTION public.register_kiosk_credential_failure(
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
  v_emp_id uuid;
  v_emp_locked timestamptz;
  v_dev_locked timestamptz;
BEGIN
  v_clean_cpf := regexp_replace(COALESCE(p_cpf, ''), '[^0-9]', '', 'g');

  SELECT encode(
    extensions.hmac(
      convert_to('totem-fail-v1|' || COALESCE(p_device_id::text, '') || '|' || v_clean_cpf, 'UTF8'),
      secret,
      'sha256'
    ),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_TOTEM_PROOF' USING ERRCODE = '42501';
  END IF;

  SELECT id, organization_id, company_id INTO v_dev
    FROM public.totem_devices
   WHERE id = p_device_id AND active = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('locked_until', NULL);
  END IF;

  SELECT e.id INTO v_emp_id
    FROM public.employees e
   WHERE e.company_id = v_dev.company_id
     AND e.organization_id = v_dev.organization_id
     AND e.cpf = v_clean_cpf::char(11)
     AND e.active = true;

  IF v_emp_id IS NOT NULL THEN
    v_emp_locked := public.np_kiosk_bump_failure('EMPLOYEE', v_emp_id, v_dev.organization_id, 5);
  END IF;
  v_dev_locked := public.np_kiosk_bump_failure('DEVICE', v_dev.id, v_dev.organization_id, 20);

  RETURN jsonb_build_object('locked_until', COALESCE(v_emp_locked, v_dev_locked));
END;
$$;

REVOKE ALL ON FUNCTION public.register_kiosk_credential_failure(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_kiosk_credential_failure(uuid, text, text)
  TO anon, authenticated;

-- resolve_kiosk_employee_credentials: mesmo contrato da 0007 + recusa enquanto houver bloqueio.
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

  IF public.np_kiosk_is_locked('DEVICE', v_dev.id) THEN
    RAISE EXCEPTION 'KIOSK_LOCKED: too many failed attempts on this device' USING ERRCODE = 'P0001';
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

  IF public.np_kiosk_is_locked('EMPLOYEE', v_emp.id) THEN
    RAISE EXCEPTION 'KIOSK_LOCKED: too many failed attempts for this employee' USING ERRCODE = 'P0001';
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

-- =====================================================================
-- 2. Índices de FKs sem cobertura (achados da auditoria supabase-postgres-best-practices)
-- =====================================================================
CREATE INDEX IF NOT EXISTS idx_time_bank_entries_timesheet ON public.time_bank_entries (timesheet_id);
CREATE INDEX IF NOT EXISTS idx_employee_invitations_employee ON public.employee_invitations (employee_id);
CREATE INDEX IF NOT EXISTS idx_holidays_branch ON public.holidays (branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_totem_devices_branch ON public.totem_devices (branch_id);
CREATE INDEX IF NOT EXISTS idx_rep_fiscal_records_employee ON public.rep_fiscal_records (employee_id);
CREATE INDEX IF NOT EXISTS idx_fiscal_export_logs_company ON public.fiscal_export_logs (company_id);
CREATE INDEX IF NOT EXISTS idx_time_punches_branch ON public.time_punches (branch_id);

-- =====================================================================
-- 3. Menor privilégio: resolve_totem_by_id_for_server serve só ao fluxo QR com sessão.
--    Os privilégios padrão do Supabase também concediam EXECUTE ao anon.
-- =====================================================================
REVOKE EXECUTE ON FUNCTION public.resolve_totem_by_id_for_server(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_totem_by_id_for_server(uuid, text) TO authenticated;
