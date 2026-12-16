-- Migration 0012 (Fase 4B): trilha de auditoria de segurança append-only + health check.
--
-- Eventos críticos são gravados por triggers AFTER nas tabelas de origem (não podem ser
-- esquecidos por nenhuma rota) via np_audit.record. A exportação de folha (sem escrita
-- própria) usa a RPC log_payroll_export. O x-request-id enviado pela aplicação ao
-- PostgREST (request.headers) é gravado para correlacionar evento e log estruturado.
-- metadata guarda apenas ids/enums: nunca CPF, PIN, hashes de prova ou segredos.

-- =====================================================================
-- 1. Tabela append-only
-- =====================================================================
CREATE TABLE public.security_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  company_id uuid NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_user_id uuid NULL REFERENCES auth.users(id),
  event_type text NOT NULL CHECK (event_type IN (
    'TOTEM_CREATED',
    'TOTEM_REVOKED',
    'TOTEM_PIN_SET',
    'KIOSK_UNLOCKED',
    'TIMESHEET_CLOSED',
    'TIMESHEET_SIGNED',
    'FISCAL_EXPORTED',
    'PAYROLL_EXPORTED',
    'TIME_BANK_POLICY_CHANGED',
    'LGPD_CONSENT_GRANTED',
    'LGPD_CONSENT_REVOKED',
    'MEMBER_ADDED',
    'MEMBER_ROLE_CHANGED'
  )),
  target_table text NOT NULL CHECK (target_table ~ '^[a-z_]{3,63}$'),
  target_id uuid NULL,
  request_id text NULL CHECK (request_id IS NULL OR request_id ~ '^[A-Za-z0-9._-]{8,128}$'),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object' AND pg_column_size(metadata) <= 4096),
  CONSTRAINT security_audit_events_company_org_fk
    FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id)
);

CREATE INDEX idx_security_audit_events_org_time
  ON public.security_audit_events (organization_id, occurred_at DESC, id DESC);
CREATE INDEX idx_security_audit_events_org_type_time
  ON public.security_audit_events (organization_id, event_type, occurred_at DESC);
CREATE INDEX idx_security_audit_events_actor
  ON public.security_audit_events (actor_user_id);
CREATE INDEX idx_security_audit_events_company_org
  ON public.security_audit_events (company_id, organization_id);

ALTER TABLE public.security_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_audit_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_audit_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.security_audit_events TO authenticated;

CREATE POLICY security_audit_events_select_admin
  ON public.security_audit_events
  FOR SELECT
  TO authenticated
  USING ((SELECT public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr'])));

CREATE OR REPLACE FUNCTION public.guard_security_audit_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'security_audit_events is append-only (audit trail)' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_security_audit_events_append_only
  BEFORE UPDATE OR DELETE ON public.security_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_security_audit_events_append_only();

CREATE TRIGGER trg_security_audit_events_no_truncate
  BEFORE TRUNCATE ON public.security_audit_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_security_audit_events_append_only();

-- =====================================================================
-- 2. Gravador privado
-- =====================================================================
CREATE SCHEMA IF NOT EXISTS np_audit;
REVOKE ALL ON SCHEMA np_audit FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION np_audit.current_request_id()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_id text;
BEGIN
  BEGIN
    v_id := (NULLIF(current_setting('request.headers', true), '')::jsonb) ->> 'x-request-id';
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
  IF v_id IS NULL OR v_id !~ '^[A-Za-z0-9._-]{8,128}$' THEN
    RETURN NULL;
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION np_audit.record(
  p_organization_id uuid,
  p_company_id uuid,
  p_event_type text,
  p_target_table text,
  p_target_id uuid,
  p_metadata jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.security_audit_events (
    organization_id, company_id, actor_user_id, event_type,
    target_table, target_id, request_id, metadata
  )
  VALUES (
    p_organization_id, p_company_id, (SELECT auth.uid()), p_event_type,
    p_target_table, p_target_id, np_audit.current_request_id(),
    COALESCE(jsonb_strip_nulls(p_metadata), '{}'::jsonb)
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION np_audit.current_request_id() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.record(uuid, uuid, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- =====================================================================
-- 3. Triggers nas tabelas de origem
-- =====================================================================

-- 3.1 Totens
CREATE OR REPLACE FUNCTION np_audit.on_totem_devices()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'TOTEM_CREATED', 'totem_devices', NEW.id,
      jsonb_build_object('branch_id', NEW.branch_id, 'name', NEW.name, 'totp_step_seconds', NEW.totp_step_seconds));
  ELSIF OLD.active AND NOT NEW.active THEN
    PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'TOTEM_REVOKED', 'totem_devices', NEW.id,
      jsonb_build_object('branch_id', NEW.branch_id, 'name', NEW.name));
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_totem_devices
  AFTER INSERT OR UPDATE OF active ON public.totem_devices
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_totem_devices();

-- 3.2 PIN do kiosk (nunca grava o hash)
CREATE OR REPLACE FUNCTION np_audit.on_employee_totem_pins()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'TOTEM_PIN_SET', 'employees', NEW.employee_id,
    jsonb_build_object('operation', lower(TG_OP)));
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_employee_totem_pins
  AFTER INSERT OR UPDATE OF pin_hash ON public.employee_totem_pins
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_employee_totem_pins();

-- 3.3 Desbloqueio do kiosk (o motivo livre permanece só na tabela de origem)
CREATE OR REPLACE FUNCTION np_audit.on_kiosk_unlock_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM np_audit.record(NEW.organization_id, NULL, 'KIOSK_UNLOCKED', 'kiosk_unlock_events', NEW.id,
    jsonb_build_object('scope', NEW.scope, 'subject_id', NEW.subject_id,
                       'failed_count_at_release', NEW.failed_count_at_release));
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_kiosk_unlock_events
  AFTER INSERT ON public.kiosk_unlock_events
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_kiosk_unlock_events();

-- 3.4 Espelho mensal: fechamento e assinatura
CREATE OR REPLACE FUNCTION np_audit.on_monthly_timesheets()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'TIMESHEET_CLOSED', 'monthly_timesheets', NEW.id,
      jsonb_build_object('employee_id', NEW.employee_id, 'reference_month', NEW.reference_month,
                         'time_bank_policy', NEW.time_bank_policy_applied));
  ELSIF OLD.status IS DISTINCT FROM 'SIGNED' AND NEW.status = 'SIGNED' THEN
    PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'TIMESHEET_SIGNED', 'monthly_timesheets', NEW.id,
      jsonb_build_object('employee_id', NEW.employee_id, 'reference_month', NEW.reference_month));
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_monthly_timesheets
  AFTER INSERT OR UPDATE OF status ON public.monthly_timesheets
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_monthly_timesheets();

-- 3.5 Exportação fiscal AFD/AEJ
CREATE OR REPLACE FUNCTION np_audit.on_fiscal_export_logs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'FISCAL_EXPORTED', 'fiscal_export_logs', NEW.id,
    jsonb_build_object('export_type', NEW.export_type, 'period_start', NEW.period_start,
                       'period_end', NEW.period_end, 'record_count', NEW.record_count));
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_fiscal_export_logs
  AFTER INSERT ON public.fiscal_export_logs
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_fiscal_export_logs();

-- 3.6 Política de banco de horas
CREATE OR REPLACE FUNCTION np_audit.on_companies_time_bank_policy()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.time_bank_policy IS DISTINCT FROM NEW.time_bank_policy THEN
    PERFORM np_audit.record(NEW.organization_id, NEW.id, 'TIME_BANK_POLICY_CHANGED', 'companies', NEW.id,
      jsonb_build_object('from', OLD.time_bank_policy, 'to', NEW.time_bank_policy));
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_companies_time_bank_policy
  AFTER UPDATE OF time_bank_policy ON public.companies
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_companies_time_bank_policy();

-- 3.7 LGPD: consentimento biométrico
CREATE OR REPLACE FUNCTION np_audit.on_biometric_consents()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'LGPD_CONSENT_GRANTED', 'biometric_consents', NEW.id,
      jsonb_build_object('employee_id', NEW.employee_id, 'term_version', NEW.term_version));
  ELSIF OLD.status IS DISTINCT FROM 'REVOKED' AND NEW.status = 'REVOKED' THEN
    PERFORM np_audit.record(NEW.organization_id, NEW.company_id, 'LGPD_CONSENT_REVOKED', 'biometric_consents', NEW.id,
      jsonb_build_object('employee_id', NEW.employee_id, 'term_version', NEW.term_version));
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_biometric_consents
  AFTER INSERT OR UPDATE OF status ON public.biometric_consents
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_biometric_consents();

-- 3.8 Membros da organização (papel e suspensão)
CREATE OR REPLACE FUNCTION np_audit.on_organization_members()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM np_audit.record(NEW.organization_id, NULL, 'MEMBER_ADDED', 'organization_members', NEW.id,
      jsonb_build_object('user_id', NEW.user_id, 'role', NEW.role, 'active', NEW.active));
  ELSIF OLD.role IS DISTINCT FROM NEW.role OR OLD.active IS DISTINCT FROM NEW.active THEN
    PERFORM np_audit.record(NEW.organization_id, NULL, 'MEMBER_ROLE_CHANGED', 'organization_members', NEW.id,
      jsonb_build_object('user_id', NEW.user_id, 'from_role', OLD.role, 'to_role', NEW.role,
                         'from_active', OLD.active, 'to_active', NEW.active));
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_audit_organization_members
  AFTER INSERT OR UPDATE OF role, active ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION np_audit.on_organization_members();

REVOKE ALL ON FUNCTION np_audit.on_totem_devices() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.on_employee_totem_pins() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.on_kiosk_unlock_events() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.on_monthly_timesheets() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.on_fiscal_export_logs() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.on_companies_time_bank_policy() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.on_biometric_consents() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION np_audit.on_organization_members() FROM PUBLIC, anon, authenticated;

-- =====================================================================
-- 4. RPC: exportação de folha (chamada pela rota antes de entregar o arquivo)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.log_payroll_export(
  p_organization_id uuid,
  p_company_id uuid,
  p_reference_month text,
  p_branch_id uuid,
  p_format text,
  p_row_count integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_org_role(p_organization_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_reference_month IS NULL OR p_reference_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     OR p_format IS NULL OR p_format NOT IN ('csv', 'xlsx')
     OR p_row_count IS NULL OR p_row_count < 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.companies c
     WHERE c.id = p_company_id AND c.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF p_branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.branches b
     WHERE b.id = p_branch_id AND b.company_id = p_company_id AND b.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'BRANCH_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  RETURN np_audit.record(p_organization_id, p_company_id, 'PAYROLL_EXPORTED', 'companies', p_company_id,
    jsonb_build_object('reference_month', p_reference_month, 'branch_id', p_branch_id,
                       'format', p_format, 'row_count', p_row_count));
END;
$$;

REVOKE ALL ON FUNCTION public.log_payroll_export(uuid, uuid, text, uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_payroll_export(uuid, uuid, text, uuid, text, integer) TO authenticated;

-- =====================================================================
-- 5. RPC: listagem paginada (keyset) para /painel/auditoria
-- =====================================================================
CREATE OR REPLACE FUNCTION public.list_security_audit_events(
  p_organization_id uuid,
  p_event_type text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_before_occurred_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_org_role(p_organization_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF (p_before_occurred_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'INVALID_CURSOR' USING ERRCODE = '22023';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'id', x.id,
             'occurred_at', x.occurred_at,
             'event_type', x.event_type,
             'company_id', x.company_id,
             'target_table', x.target_table,
             'target_id', x.target_id,
             'request_id', x.request_id,
             'metadata', x.metadata,
             'actor_user_id', x.actor_user_id,
             'actor_email', x.actor_email
           ) ORDER BY x.occurred_at DESC, x.id DESC)
      FROM (
        SELECT ev.*,
               CASE WHEN EXISTS (
                      SELECT 1 FROM public.organization_members m
                       WHERE m.organization_id = ev.organization_id AND m.user_id = ev.actor_user_id
                    ) THEN u.email::text END AS actor_email
          FROM public.security_audit_events ev
          LEFT JOIN auth.users u ON u.id = ev.actor_user_id
         WHERE ev.organization_id = p_organization_id
           AND (p_event_type IS NULL OR ev.event_type = p_event_type)
           AND (p_from IS NULL OR ev.occurred_at >= p_from)
           AND (p_to IS NULL OR ev.occurred_at < p_to)
           AND (p_before_occurred_at IS NULL OR (ev.occurred_at, ev.id) < (p_before_occurred_at, p_before_id))
         ORDER BY ev.occurred_at DESC, ev.id DESC
         LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
      ) x
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.list_security_audit_events(uuid, text, timestamptz, timestamptz, timestamptz, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_security_audit_events(uuid, text, timestamptz, timestamptz, timestamptz, uuid, integer) TO authenticated;

-- =====================================================================
-- 6. Health check (readiness) sem leitura de tabelas e sem service_role
-- =====================================================================
CREATE OR REPLACE FUNCTION public.health_ping()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT true;
$$;

REVOKE ALL ON FUNCTION public.health_ping() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.health_ping() TO anon, authenticated;
