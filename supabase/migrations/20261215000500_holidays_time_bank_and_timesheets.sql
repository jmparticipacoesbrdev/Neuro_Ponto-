-- Migration 0005: Feriados, Politica de Banco de Horas, Espelho Mensal Assinado e Ledger FIFO

-- ============================================================================
-- 1. Politica de Banco de Horas por empresa (CLT Art. 59 §5º / ACT)
-- ============================================================================

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS time_bank_policy text NOT NULL DEFAULT 'BANK_6M'
  CHECK (time_bank_policy IN ('NONE', 'BANK_6M', 'BANK_12M'));

-- ============================================================================
-- 2. Calendario de Feriados (nacional/estadual/municipal por org ou filial)
-- ============================================================================

CREATE TABLE public.holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  branch_id uuid NULL REFERENCES public.branches(id),
  holiday_date date NOT NULL,
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX ux_holidays_org_branch_date
  ON public.holidays (organization_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), holiday_date);

CREATE INDEX idx_holidays_org_date
  ON public.holidays (organization_id, holiday_date);

ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.holidays FORCE ROW LEVEL SECURITY;

CREATE POLICY holidays_select_member
  ON public.holidays
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id));

CREATE POLICY holidays_insert_admin_hr
  ON public.holidays
  FOR INSERT
  TO authenticated
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

CREATE POLICY holidays_update_admin_hr
  ON public.holidays
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

CREATE POLICY holidays_delete_admin_hr
  ON public.holidays
  FOR DELETE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

-- Garante que branch_id (quando informado) pertence a mesma organization_id
CREATE OR REPLACE FUNCTION public.validate_holiday_branch_org()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.branch_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.branches b
       WHERE b.id = NEW.branch_id
         AND b.organization_id = NEW.organization_id
    ) THEN
      RAISE EXCEPTION 'INVALID_HOLIDAY_BRANCH: branch does not belong to organization'
        USING ERRCODE = '23503';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_holidays_validate_branch
  BEFORE INSERT OR UPDATE ON public.holidays
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_holiday_branch_org();

-- ============================================================================
-- 3. Espelho de Ponto Mensal Congelado (monthly_timesheets)
-- ============================================================================

CREATE TABLE public.monthly_timesheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  reference_month char(7) NOT NULL CHECK (reference_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  period_start date NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('CLOSED', 'SIGNED')),
  time_bank_policy_applied text NOT NULL CHECK (time_bank_policy_applied IN ('NONE', 'BANK_6M', 'BANK_12M')),
  snapshot_json jsonb NOT NULL,
  totals_json jsonb NOT NULL,
  timesheet_hash char(64) NOT NULL,
  closed_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  closed_at timestamptz NOT NULL DEFAULT now(),
  signed_by_user_id uuid NULL REFERENCES auth.users(id),
  signed_at timestamptz NULL,
  signature_ip inet NULL,
  signature_user_agent text NULL,
  signature_hash char(64) NULL,
  CONSTRAINT monthly_timesheets_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT monthly_timesheets_emp_month_unique UNIQUE (employee_id, reference_month),
  CONSTRAINT monthly_timesheets_period_check CHECK (period_end >= period_start),
  CONSTRAINT monthly_timesheets_signature_state_check
    CHECK (
      (status = 'CLOSED' AND signed_by_user_id IS NULL AND signed_at IS NULL AND signature_hash IS NULL)
      OR (status = 'SIGNED' AND signed_by_user_id IS NOT NULL AND signed_at IS NOT NULL AND signature_hash IS NOT NULL)
    )
);

CREATE INDEX idx_monthly_timesheets_org_month
  ON public.monthly_timesheets (organization_id, reference_month DESC);

CREATE INDEX idx_monthly_timesheets_emp_period
  ON public.monthly_timesheets (employee_id, period_start, period_end);

ALTER TABLE public.monthly_timesheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_timesheets FORCE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.monthly_timesheets FROM anon, authenticated;

CREATE POLICY monthly_timesheets_select_privileged
  ON public.monthly_timesheets
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

CREATE POLICY monthly_timesheets_select_self
  ON public.monthly_timesheets
  FOR SELECT
  TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = monthly_timesheets.employee_id
         AND e.user_id = (SELECT auth.uid())
    )
  );

-- Imutabilidade do Espelho Mensal
CREATE OR REPLACE FUNCTION public.guard_monthly_timesheets_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'monthly_timesheets cannot be deleted for legal compliance'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'SIGNED' THEN
      RAISE EXCEPTION 'TIMESHEET_SIGNED_IMMUTABLE: signed timesheet cannot be modified'
        USING ERRCODE = '42501';
    END IF;

    -- Unica transicao valida apos CLOSED e a assinatura (CLOSED -> SIGNED) sem alterar snapshot/totals/hash
    IF NEW.status <> 'SIGNED'
       OR NEW.snapshot_json IS DISTINCT FROM OLD.snapshot_json
       OR NEW.totals_json IS DISTINCT FROM OLD.totals_json
       OR NEW.timesheet_hash IS DISTINCT FROM OLD.timesheet_hash
       OR NEW.reference_month IS DISTINCT FROM OLD.reference_month
       OR NEW.period_start IS DISTINCT FROM OLD.period_start
       OR NEW.period_end IS DISTINCT FROM OLD.period_end
       OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
       OR NEW.company_id IS DISTINCT FROM OLD.company_id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'TIMESHEET_SNAPSHOT_IMMUTABLE: closed timesheet snapshot cannot be altered'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_monthly_timesheets_guard
  BEFORE UPDATE OR DELETE ON public.monthly_timesheets
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_monthly_timesheets_immutability();

CREATE TRIGGER trg_monthly_timesheets_no_truncate
  BEFORE TRUNCATE ON public.monthly_timesheets
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_monthly_timesheets_immutability();

-- ============================================================================
-- 4. Trava PERIOD_CLOSED em punch_adjustments (nenhum ajuste em periodo fechado)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.guard_adjustments_closed_period()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.monthly_timesheets mt
     WHERE mt.employee_id = NEW.employee_id
       AND NEW.shift_date BETWEEN mt.period_start AND mt.period_end
  ) THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: cannot create or review adjustments inside a closed timesheet period'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_punch_adjustments_closed_period
  BEFORE INSERT OR UPDATE ON public.punch_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_adjustments_closed_period();

-- ============================================================================
-- 5. Ledger Contabil Append-Only do Banco de Horas (time_bank_entries)
-- ============================================================================

CREATE TABLE public.time_bank_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  timesheet_id uuid NULL REFERENCES public.monthly_timesheets(id),
  entry_type text NOT NULL CHECK (entry_type IN ('CREDIT', 'DEBIT', 'EXPIRATION_PAYOUT', 'MANUAL_SETTLEMENT')),
  minutes integer NOT NULL CHECK (minutes <> 0),
  reference_month char(7) NOT NULL CHECK (reference_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  expires_at date NULL,
  note text NULL,
  created_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT time_bank_entries_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT time_bank_entries_sign_check
    CHECK (
      (entry_type = 'CREDIT' AND minutes > 0 AND expires_at IS NOT NULL)
      OR (entry_type IN ('DEBIT', 'EXPIRATION_PAYOUT', 'MANUAL_SETTLEMENT') AND minutes < 0)
    )
);

CREATE INDEX idx_time_bank_entries_emp_created
  ON public.time_bank_entries (employee_id, created_at ASC);

CREATE INDEX idx_time_bank_entries_org_month
  ON public.time_bank_entries (organization_id, reference_month DESC);

ALTER TABLE public.time_bank_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.time_bank_entries FORCE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.time_bank_entries FROM anon, authenticated;

CREATE POLICY time_bank_entries_select_privileged
  ON public.time_bank_entries
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

CREATE POLICY time_bank_entries_select_self
  ON public.time_bank_entries
  FOR SELECT
  TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = time_bank_entries.employee_id
         AND e.user_id = (SELECT auth.uid())
    )
  );

CREATE OR REPLACE FUNCTION public.prevent_time_bank_entries_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'time_bank_entries is an append-only accounting ledger'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_time_bank_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON public.time_bank_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_time_bank_entries_mutation();

CREATE TRIGGER trg_time_bank_entries_no_truncate
  BEFORE TRUNCATE ON public.time_bank_entries
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_time_bank_entries_mutation();

-- ============================================================================
-- 6. Funcao deterministica de signature_hash (SHA-256 UTC fixo)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.compute_timesheet_signature_hash(
  p_timesheet_hash text,
  p_signed_by_user_id uuid,
  p_signed_at timestamptz,
  p_employee_cpf text
)
RETURNS char(64)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT encode(
    extensions.digest(
      convert_to(
        trim(p_timesheet_hash) || '|' ||
        p_signed_by_user_id::text || '|' ||
        to_char(p_signed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' ||
        trim(p_employee_cpf),
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  )::char(64);
$$;

-- ============================================================================
-- 7. RPC Atomica: close_monthly_timesheet
-- ============================================================================

CREATE OR REPLACE FUNCTION public.close_monthly_timesheet(
  p_employee_id uuid,
  p_reference_month text,
  p_period_start date,
  p_period_end date,
  p_snapshot_json jsonb,
  p_totals_json jsonb,
  p_timesheet_hash text,
  p_bank_entries_json jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_emp record;
  v_pending_count integer;
  v_timesheet_id uuid;
  v_now timestamptz;
  v_entry jsonb;
  v_entries_inserted integer := 0;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  IF p_reference_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'INVALID_MONTH: reference_month must be YYYY-MM'
      USING ERRCODE = '22023';
  END IF;

  IF p_timesheet_hash IS NULL OR char_length(trim(p_timesheet_hash)) <> 64 THEN
    RAISE EXCEPTION 'INVALID_HASH: timesheet_hash must be a 64-char SHA-256 hex digest'
      USING ERRCODE = '22023';
  END IF;

  SELECT e.id, e.organization_id, e.company_id, c.time_bank_policy
    INTO v_emp
    FROM public.employees e
    JOIN public.companies c ON c.id = e.company_id
   WHERE e.id = p_employee_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND: employee does not exist'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN: only owner, admin or hr can close monthly timesheets'
      USING ERRCODE = '42501';
  END IF;

  -- Nao permite fechar mes com solicitacoes de ajuste pendentes no periodo
  SELECT count(*)
    INTO v_pending_count
    FROM public.punch_adjustments pa
   WHERE pa.employee_id = v_emp.id
     AND pa.shift_date BETWEEN p_period_start AND p_period_end
     AND pa.status = 'PENDING';

  IF v_pending_count > 0 THEN
    RAISE EXCEPTION 'PENDING_ADJUSTMENTS_EXIST: resolve % pending adjustment(s) before closing period',
      v_pending_count
      USING ERRCODE = 'P0001';
  END IF;

  v_now := now();

  INSERT INTO public.monthly_timesheets (
    organization_id,
    company_id,
    employee_id,
    reference_month,
    period_start,
    period_end,
    status,
    time_bank_policy_applied,
    snapshot_json,
    totals_json,
    timesheet_hash,
    closed_by_user_id,
    closed_at
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.id,
    p_reference_month,
    p_period_start,
    p_period_end,
    'CLOSED',
    v_emp.time_bank_policy,
    p_snapshot_json,
    p_totals_json,
    trim(p_timesheet_hash)::char(64),
    v_user_id,
    v_now
  )
  RETURNING id INTO v_timesheet_id;

  -- Grava lancamentos contabeis FIFO do Banco de Horas na mesma transacao
  IF p_bank_entries_json IS NOT NULL AND jsonb_typeof(p_bank_entries_json) = 'array' THEN
    FOR v_entry IN SELECT * FROM jsonb_array_elements(p_bank_entries_json)
    LOOP
      INSERT INTO public.time_bank_entries (
        organization_id,
        company_id,
        employee_id,
        timesheet_id,
        entry_type,
        minutes,
        reference_month,
        expires_at,
        note,
        created_by_user_id
      )
      VALUES (
        v_emp.organization_id,
        v_emp.company_id,
        v_emp.id,
        v_timesheet_id,
        v_entry->>'entry_type',
        (v_entry->>'minutes')::integer,
        p_reference_month,
        NULLIF(v_entry->>'expires_at', '')::date,
        NULLIF(v_entry->>'note', ''),
        v_user_id
      );
      v_entries_inserted := v_entries_inserted + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'id', v_timesheet_id,
    'reference_month', p_reference_month,
    'status', 'CLOSED',
    'timesheet_hash', trim(p_timesheet_hash),
    'bank_entries_inserted', v_entries_inserted,
    'closed_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.close_monthly_timesheet(uuid, text, date, date, jsonb, jsonb, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.close_monthly_timesheet(uuid, text, date, date, jsonb, jsonb, text, jsonb) TO authenticated;

-- ============================================================================
-- 8. RPC: sign_monthly_timesheet (somente o proprio colaborador com CPF)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sign_monthly_timesheet(
  p_timesheet_id uuid,
  p_cpf_confirmation text,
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
  v_clean_cpf text;
  v_ts record;
  v_emp record;
  v_now timestamptz;
  v_sig_hash char(64);
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  v_clean_cpf := regexp_replace(COALESCE(p_cpf_confirmation, ''), '[^0-9]', '', 'g');
  IF char_length(v_clean_cpf) <> 11 THEN
    RAISE EXCEPTION 'CPF_MISMATCH: invalid CPF confirmation'
      USING ERRCODE = '42501';
  END IF;

  SELECT mt.*
    INTO v_ts
    FROM public.monthly_timesheets mt
   WHERE mt.id = p_timesheet_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TIMESHEET_NOT_FOUND: timesheet does not exist'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT e.id, e.user_id, e.cpf, e.full_name
    INTO v_emp
    FROM public.employees e
   WHERE e.id = v_ts.employee_id;

  IF v_emp.user_id IS DISTINCT FROM v_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN: only the employee can sign their own monthly timesheet'
      USING ERRCODE = '42501';
  END IF;

  IF v_ts.status = 'SIGNED' THEN
    RAISE EXCEPTION 'ALREADY_SIGNED: monthly timesheet is already signed'
      USING ERRCODE = 'P0001';
  END IF;

  IF trim(v_emp.cpf) <> v_clean_cpf THEN
    RAISE EXCEPTION 'CPF_MISMATCH: CPF confirmation does not match employee record'
      USING ERRCODE = '42501';
  END IF;

  v_now := now();
  v_sig_hash := public.compute_timesheet_signature_hash(
    v_ts.timesheet_hash,
    v_user_id,
    v_now,
    v_emp.cpf
  );

  UPDATE public.monthly_timesheets
     SET status = 'SIGNED',
         signed_by_user_id = v_user_id,
         signed_at = v_now,
         signature_ip = p_ip_address,
         signature_user_agent = left(COALESCE(p_user_agent, ''), 500),
         signature_hash = v_sig_hash
   WHERE id = v_ts.id;

  RETURN jsonb_build_object(
    'id', v_ts.id,
    'reference_month', v_ts.reference_month,
    'status', 'SIGNED',
    'timesheet_hash', trim(v_ts.timesheet_hash),
    'signed_by_user_id', v_user_id,
    'signed_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'signature_hash', trim(v_sig_hash)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sign_monthly_timesheet(uuid, text, inet, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sign_monthly_timesheet(uuid, text, inet, text) TO authenticated;
