-- Migration 0006: Ferias (Art. 130/134/143), Sobreaviso (Art. 244 §2º) e Auditoria Fiscal (AFD/AEJ)

-- ============================================================================
-- 1. Gestao de Ferias (vacation_requests)
-- ============================================================================

CREATE TABLE public.vacation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  acquisition_start date NOT NULL,
  acquisition_end date NOT NULL,
  concession_limit date NOT NULL,
  entitled_days integer NOT NULL DEFAULT 30 CHECK (entitled_days IN (0, 12, 18, 24, 30)),
  start_date date NOT NULL,
  end_date date NOT NULL,
  days_count integer NOT NULL,
  abono_pecuniario_days integer NOT NULL DEFAULT 0,
  abono_requires_employer_consent boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by_user_id uuid NULL REFERENCES auth.users(id),
  reviewed_at timestamptz NULL,
  review_note text NULL,
  CONSTRAINT vacation_requests_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT vacation_requests_dates_check
    CHECK (
      acquisition_end > acquisition_start
      AND concession_limit > acquisition_end
      AND end_date >= start_date
      AND days_count = (end_date - start_date + 1)
    ),
  CONSTRAINT vacation_requests_days_and_abono_check
    CHECK (
      entitled_days > 0
      AND days_count >= 5
      AND abono_pecuniario_days >= 0
      AND abono_pecuniario_days <= (entitled_days / 3)
      AND (days_count + abono_pecuniario_days) <= entitled_days
    ),
  CONSTRAINT vacation_requests_review_state_check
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

CREATE INDEX idx_vacation_requests_org_status
  ON public.vacation_requests (organization_id, status, start_date DESC);

CREATE INDEX idx_vacation_requests_emp_dates
  ON public.vacation_requests (employee_id, start_date, end_date);

ALTER TABLE public.vacation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vacation_requests FORCE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.vacation_requests FROM anon, authenticated;

CREATE POLICY vacation_requests_select_privileged
  ON public.vacation_requests
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

CREATE POLICY vacation_requests_select_self
  ON public.vacation_requests
  FOR SELECT
  TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = vacation_requests.employee_id
         AND e.user_id = (SELECT auth.uid())
    )
  );

-- Imutabilidade de auditoria de ferias
CREATE OR REPLACE FUNCTION public.guard_vacation_requests_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'vacation_requests cannot be deleted for audit compliance'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status IN ('APPROVED', 'REJECTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'VACATION_IMMUTABLE: finalized vacation request cannot be modified'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_vacation_requests_guard
  BEFORE UPDATE OR DELETE ON public.vacation_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_vacation_requests_immutability();

CREATE TRIGGER trg_vacation_requests_no_truncate
  BEFORE TRUNCATE ON public.vacation_requests
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_vacation_requests_immutability();

-- ============================================================================
-- Helper SQL: verifica se data e DSR ou feriado (org OU filial) para Art. 134 §3º
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_rest_or_holiday_for_employee(
  p_employee_id uuid,
  p_check_date date
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_emp record;
  v_dow integer;
  v_work_days integer[];
  v_anchor date;
BEGIN
  SELECT
    e.organization_id,
    e.branch_id,
    ws.schedule_type,
    ws.config
    INTO v_emp
    FROM public.employees e
    JOIN public.work_schedules ws ON ws.id = e.work_schedule_id
   WHERE e.id = p_employee_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- 1. Feriado organizacional OU estadual/municipal da filial (branch_id)
  IF EXISTS (
    SELECT 1
      FROM public.holidays h
     WHERE h.organization_id = v_emp.organization_id
       AND (h.branch_id IS NULL OR h.branch_id = v_emp.branch_id)
       AND h.holiday_date = p_check_date
  ) THEN
    RETURN true;
  END IF;

  -- 2. Dia de folga/DSR da escala do colaborador
  IF v_emp.schedule_type = '12x36' THEN
    v_anchor := NULLIF(v_emp.config->>'anchorDate', '')::date;
    IF v_anchor IS NOT NULL THEN
      RETURN (abs(p_check_date - v_anchor) % 2) <> 0;
    END IF;
    RETURN false;
  END IF;

  v_dow := EXTRACT(DOW FROM p_check_date)::integer;
  IF jsonb_typeof(v_emp.config->'workDays') = 'array' THEN
    SELECT ARRAY(SELECT jsonb_array_elements_text(v_emp.config->'workDays')::integer)
      INTO v_work_days;
  ELSIF v_emp.schedule_type = '6x1' THEN
    v_work_days := ARRAY[1, 2, 3, 4, 5, 6];
  ELSE
    v_work_days := ARRAY[1, 2, 3, 4, 5];
  END IF;

  RETURN NOT (v_dow = ANY(v_work_days));
END;
$$;

-- ============================================================================
-- RPC: request_vacation (valida Art. 130, 134 §1º/§3º e Art. 143 §1º no Postgres)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.request_vacation(
  p_acquisition_start date,
  p_acquisition_end date,
  p_start_date date,
  p_end_date date,
  p_entitled_days integer DEFAULT 30,
  p_abono_pecuniario_days integer DEFAULT 0,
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
  v_match_count integer;
  v_days_count integer;
  v_max_abono integer;
  v_concession_limit date;
  v_requires_consent boolean;
  v_existing_count integer;
  v_existing_days integer;
  v_existing_abono integer;
  v_existing_has_14 boolean;
  v_remaining_gozo_after integer;
  v_req_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  IF p_employee_id IS NOT NULL THEN
    SELECT e.id, e.organization_id, e.company_id, e.branch_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
     WHERE e.id = p_employee_id
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id);

    IF NOT FOUND OR NOT v_emp.active THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE: employee not found or inactive'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_emp.user_id IS DISTINCT FROM v_user_id THEN
      IF NOT public.has_org_role(v_emp.organization_id, ARRAY['owner', 'admin', 'hr', 'manager']) THEN
        RAISE EXCEPTION 'FORBIDDEN: cannot request vacation for another employee'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NOT public.is_org_member(v_emp.organization_id) THEN
      RAISE EXCEPTION 'FORBIDDEN: inactive membership'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    SELECT count(*)
      INTO v_match_count
      FROM public.employees e
      JOIN public.organization_members om
        ON om.organization_id = e.organization_id
       AND om.user_id = e.user_id
       AND om.active = true
     WHERE e.user_id = v_user_id
       AND e.active = true
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id);

    IF v_match_count = 0 THEN
      RAISE EXCEPTION 'EMPLOYEE_INACTIVE: no active employee profile found'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_match_count > 1 THEN
      RAISE EXCEPTION 'AMBIGUOUS_EMPLOYMENT: multiple active employments found'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT e.id, e.organization_id, e.company_id, e.branch_id, e.user_id, e.active
      INTO v_emp
      FROM public.employees e
      JOIN public.organization_members om
        ON om.organization_id = e.organization_id
       AND om.user_id = e.user_id
       AND om.active = true
     WHERE e.user_id = v_user_id
       AND e.active = true
       AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
     LIMIT 1;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vacation:' || v_emp.id::text, 0));

  IF p_entitled_days NOT IN (12, 18, 24, 30) THEN
    RAISE EXCEPTION 'INVALID_ENTITLED_DAYS: entitled_days must be 12, 18, 24 or 30 (Art. 130 CLT)'
      USING ERRCODE = '22023';
  END IF;

  IF p_end_date < p_start_date THEN
    RAISE EXCEPTION 'INVALID_DATES: end_date must be >= start_date'
      USING ERRCODE = '22023';
  END IF;

  v_days_count := (p_end_date - p_start_date) + 1;
  v_max_abono := p_entitled_days / 3;

  IF v_days_count < 5 THEN
    RAISE EXCEPTION 'VACATION_MIN_5_DAYS: each vacation period must be at least 5 days (Art. 134 §1º)'
      USING ERRCODE = '22023';
  END IF;

  IF p_abono_pecuniario_days < 0 OR p_abono_pecuniario_days > v_max_abono THEN
    RAISE EXCEPTION 'ABONO_EXCEEDS_ONE_THIRD: abono_pecuniario_days cannot exceed floor(entitled_days / 3) = % (Art. 143 CLT)',
      v_max_abono
      USING ERRCODE = '22023';
  END IF;

  -- Art. 134 §3º: vedado iniciar ferias no dia ou nos 2 dias que antecedem DSR ou feriado (org ou filial)
  IF public.is_rest_or_holiday_for_employee(v_emp.id, p_start_date)
     OR public.is_rest_or_holiday_for_employee(v_emp.id, p_start_date + 1)
     OR public.is_rest_or_holiday_for_employee(v_emp.id, p_start_date + 2) THEN
    RAISE EXCEPTION 'VACATION_START_BEFORE_REST_FORBIDDEN: vacation cannot start on or within 2 days before a rest day or holiday (Art. 134 §3º CLT)'
      USING ERRCODE = '22023';
  END IF;

  -- Sem sobreposicao com ferias PENDING ou APPROVED
  IF EXISTS (
    SELECT 1
      FROM public.vacation_requests vr
     WHERE vr.employee_id = v_emp.id
       AND vr.status IN ('PENDING', 'APPROVED')
       AND vr.start_date <= p_end_date
       AND vr.end_date >= p_start_date
  ) THEN
    RAISE EXCEPTION 'VACATION_OVERLAP: requested dates overlap an existing vacation request'
      USING ERRCODE = '23505';
  END IF;

  -- Validacao de saldo e fracionamento no periodo aquisitivo (Art. 134 §1º)
  SELECT
    count(*),
    COALESCE(sum(vr.days_count), 0),
    COALESCE(sum(vr.abono_pecuniario_days), 0),
    COALESCE(bool_or(vr.days_count >= 14), false)
    INTO v_existing_count, v_existing_days, v_existing_abono, v_existing_has_14
    FROM public.vacation_requests vr
   WHERE vr.employee_id = v_emp.id
     AND vr.acquisition_start = p_acquisition_start
     AND vr.acquisition_end = p_acquisition_end
     AND vr.status IN ('PENDING', 'APPROVED');

  IF v_existing_count >= 3 THEN
    RAISE EXCEPTION 'VACATION_MAX_3_SPLITS: at most 3 vacation periods per acquisition cycle (Art. 134 §1º)'
      USING ERRCODE = '22023';
  END IF;

  IF (v_existing_abono + p_abono_pecuniario_days) > v_max_abono THEN
    RAISE EXCEPTION 'ABONO_EXCEEDS_ONE_THIRD: total abono for cycle cannot exceed % days', v_max_abono
      USING ERRCODE = '22023';
  END IF;

  IF (v_existing_days + v_days_count + v_existing_abono + p_abono_pecuniario_days) > p_entitled_days THEN
    RAISE EXCEPTION 'VACATION_INSUFFICIENT_BALANCE: requested days + abono exceed entitled_days (%)' , p_entitled_days
      USING ERRCODE = '22023';
  END IF;

  -- Se o total de gozo disponivel (entitled - total_abono) >= 14, garante que havera ao menos uma parcela >= 14 dias
  v_remaining_gozo_after := p_entitled_days - (v_existing_days + v_days_count + v_existing_abono + p_abono_pecuniario_days);
  IF (p_entitled_days - (v_existing_abono + p_abono_pecuniario_days)) >= 14
     AND NOT (v_existing_has_14 OR v_days_count >= 14) THEN
    IF v_existing_count + 1 = 3 OR v_remaining_gozo_after < 14 THEN
      RAISE EXCEPTION 'VACATION_SPLIT_RULE_VIOLATION: at least one vacation period must be >= 14 days (Art. 134 §1º CLT)'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Saldo restante nao pode ficar entre 1 e 4 dias (impossibilitaria nova parcela >= 5d)
  IF v_remaining_gozo_after > 0 AND v_remaining_gozo_after < 5 THEN
    RAISE EXCEPTION 'VACATION_SPLIT_RULE_VIOLATION: remaining balance (% days) would be less than minimum 5-day period',
      v_remaining_gozo_after
      USING ERRCODE = '22023';
  END IF;

  v_concession_limit := (p_acquisition_end + interval '1 year')::date;

  -- Art. 143 §1º: pedido de abono pecuniario apos 15 dias antes do fim do periodo aquisitivo exige aceite da empresa
  v_requires_consent := (p_abono_pecuniario_days > 0) AND (current_date > (p_acquisition_end - 15));

  INSERT INTO public.vacation_requests (
    organization_id,
    company_id,
    employee_id,
    acquisition_start,
    acquisition_end,
    concession_limit,
    entitled_days,
    start_date,
    end_date,
    days_count,
    abono_pecuniario_days,
    abono_requires_employer_consent,
    status,
    requested_by_user_id
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.id,
    p_acquisition_start,
    p_acquisition_end,
    v_concession_limit,
    p_entitled_days,
    p_start_date,
    p_end_date,
    v_days_count,
    p_abono_pecuniario_days,
    v_requires_consent,
    'PENDING',
    v_user_id
  )
  RETURNING id INTO v_req_id;

  RETURN jsonb_build_object(
    'id', v_req_id,
    'employee_id', v_emp.id,
    'days_count', v_days_count,
    'abono_pecuniario_days', p_abono_pecuniario_days,
    'abono_requires_employer_consent', v_requires_consent,
    'status', 'PENDING'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.request_vacation(date, date, date, date, integer, integer, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_vacation(date, date, date, date, integer, integer, uuid, uuid) TO authenticated;

-- ============================================================================
-- RPC: review_vacation_request (segregacao de funcoes: bloqueia auto-aprovacao exceto owner)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.review_vacation_request(
  p_vacation_id uuid,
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
  v_req record;
  v_role text;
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
    RAISE EXCEPTION 'REVIEW_NOTE_REQUIRED: rejection requires at least 5 characters'
      USING ERRCODE = '22023';
  END IF;

  SELECT vr.* INTO v_req FROM public.vacation_requests vr WHERE vr.id = p_vacation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VACATION_NOT_FOUND: vacation request does not exist'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT om.role
    INTO v_role
    FROM public.organization_members om
    JOIN public.organizations o ON o.id = om.organization_id AND o.active = true
   WHERE om.organization_id = v_req.organization_id
     AND om.user_id = v_user_id
     AND om.active = true;

  IF v_role IS NULL OR v_role NOT IN ('owner', 'admin', 'hr', 'manager') THEN
    RAISE EXCEPTION 'FORBIDDEN: insufficient role to review vacation requests'
      USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'ALREADY_REVIEWED: vacation request is already %', v_req.status
      USING ERRCODE = 'P0001';
  END IF;

  SELECT e.user_id INTO v_emp_user_id FROM public.employees e WHERE e.id = v_req.employee_id;

  IF v_emp_user_id = v_user_id AND v_role <> 'owner' THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: users cannot review their own vacation request (except owner)'
      USING ERRCODE = '42501';
  END IF;

  v_now := now();
  UPDATE public.vacation_requests
     SET status = p_decision,
         reviewed_by_user_id = v_user_id,
         reviewed_at = v_now,
         review_note = NULLIF(trim(COALESCE(p_review_note, '')), '')
   WHERE id = v_req.id;

  RETURN jsonb_build_object('id', v_req.id, 'status', p_decision);
END;
$$;

REVOKE ALL ON FUNCTION public.review_vacation_request(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_vacation_request(uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_vacation_request(p_vacation_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_req record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  SELECT vr.* INTO v_req FROM public.vacation_requests vr WHERE vr.id = p_vacation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VACATION_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF v_req.requested_by_user_id <> v_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN: only the requester can cancel' USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'ALREADY_REVIEWED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.vacation_requests SET status = 'CANCELLED' WHERE id = v_req.id;
  RETURN jsonb_build_object('id', v_req.id, 'status', 'CANCELLED');
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_vacation_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_vacation_request(uuid) TO authenticated;

-- ============================================================================
-- 2. Sobreaviso (on_call_shifts — Art. 244 §2º CLT: teto 24h + sem sobreposicao)
-- ============================================================================

CREATE TABLE public.on_call_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  note text NULL,
  status text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'CANCELLED')),
  created_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT on_call_shifts_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT on_call_shifts_duration_check
    CHECK (
      ends_at > starts_at
      AND (ends_at - starts_at) <= interval '24 hours'
    )
);

CREATE INDEX idx_on_call_shifts_emp_time
  ON public.on_call_shifts (employee_id, starts_at DESC);

CREATE INDEX idx_on_call_shifts_org_time
  ON public.on_call_shifts (organization_id, starts_at DESC);

ALTER TABLE public.on_call_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.on_call_shifts FORCE ROW LEVEL SECURITY;

CREATE POLICY on_call_shifts_select_privileged
  ON public.on_call_shifts
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

CREATE POLICY on_call_shifts_select_self
  ON public.on_call_shifts
  FOR SELECT
  TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = on_call_shifts.employee_id
         AND e.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY on_call_shifts_insert_privileged
  ON public.on_call_shifts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])
    AND created_by_user_id = (SELECT auth.uid())
  );

CREATE POLICY on_call_shifts_update_privileged
  ON public.on_call_shifts
  FOR UPDATE
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

-- Trigger: bloqueia sobreposicao de escalas de sobreaviso SCHEDULED e sobreposicao com jornada fixa
CREATE OR REPLACE FUNCTION public.validate_on_call_shift()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_emp record;
  v_d date;
  v_work_start timestamptz;
  v_work_end timestamptz;
  v_local_start date;
  v_local_end date;
BEGIN
  IF NEW.status <> 'SCHEDULED' THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('oncall:' || NEW.employee_id::text, 0));

  -- 1. Sem sobreposicao com outra escala de sobreaviso SCHEDULED
  IF EXISTS (
    SELECT 1
      FROM public.on_call_shifts o
     WHERE o.employee_id = NEW.employee_id
       AND o.id <> NEW.id
       AND o.status = 'SCHEDULED'
       AND o.starts_at < NEW.ends_at
       AND o.ends_at > NEW.starts_at
  ) THEN
    RAISE EXCEPTION 'ON_CALL_OVERLAP: on-call shift overlaps an existing scheduled shift'
      USING ERRCODE = '23505';
  END IF;

  -- 2. Nao pode sobrepor o horario normal de expediente (sobreaviso so existe fora da jornada)
  SELECT
    b.timezone,
    ws.schedule_type,
    ws.entry_time,
    ws.exit_time
    INTO v_emp
    FROM public.employees e
    JOIN public.branches b ON b.id = e.branch_id
    JOIN public.work_schedules ws ON ws.id = e.work_schedule_id
   WHERE e.id = NEW.employee_id;

  IF FOUND AND v_emp.schedule_type <> 'flexible' AND v_emp.entry_time IS NOT NULL AND v_emp.exit_time IS NOT NULL THEN
    v_local_start := ((NEW.starts_at AT TIME ZONE v_emp.timezone)::date) - 1;
    v_local_end := ((NEW.ends_at AT TIME ZONE v_emp.timezone)::date) + 1;

    FOR v_d IN SELECT generate_series(v_local_start, v_local_end, interval '1 day')::date LOOP
      IF NOT public.is_rest_or_holiday_for_employee(NEW.employee_id, v_d) THEN
        v_work_start := ((v_d + v_emp.entry_time) AT TIME ZONE v_emp.timezone);
        IF v_emp.exit_time <= v_emp.entry_time THEN
          v_work_end := (((v_d + 1) + v_emp.exit_time) AT TIME ZONE v_emp.timezone);
        ELSE
          v_work_end := ((v_d + v_emp.exit_time) AT TIME ZONE v_emp.timezone);
        END IF;

        IF NEW.starts_at < v_work_end AND NEW.ends_at > v_work_start THEN
          RAISE EXCEPTION 'ON_CALL_OVERLAPS_WORK_SHIFT: on-call shift cannot overlap scheduled working hours'
            USING ERRCODE = '23514';
        END IF;
      END IF;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_on_call_shifts_validate
  BEFORE INSERT OR UPDATE ON public.on_call_shifts
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_on_call_shift();

-- ============================================================================
-- 3. Auditoria de Exportacoes Fiscais (fiscal_export_logs — AFD / AEJ)
-- ============================================================================

CREATE TABLE public.fiscal_export_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  export_type text NOT NULL CHECK (export_type IN ('AFD', 'AEJ')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  record_count integer NOT NULL CHECK (record_count >= 0),
  file_sha256 char(64) NOT NULL,
  exported_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  exported_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fiscal_export_logs_company_org_fk
    FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id)
);

CREATE INDEX idx_fiscal_export_logs_org_time
  ON public.fiscal_export_logs (organization_id, exported_at DESC);

ALTER TABLE public.fiscal_export_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_export_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY fiscal_export_logs_select_admin_hr
  ON public.fiscal_export_logs
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

CREATE POLICY fiscal_export_logs_insert_admin_hr
  ON public.fiscal_export_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr'])
    AND exported_by_user_id = (SELECT auth.uid())
  );

CREATE OR REPLACE FUNCTION public.prevent_fiscal_export_logs_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'fiscal_export_logs is append-only for audit compliance'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_fiscal_export_logs_append_only
  BEFORE UPDATE OR DELETE ON public.fiscal_export_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_fiscal_export_logs_mutation();
