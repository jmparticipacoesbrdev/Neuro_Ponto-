-- Etapa 2. O papel pertence à organização. A conta e o CPF não são campos de edição de RH.
-- Nenhum cliente usa TRUNCATE, REFERENCES ou TRIGGER (não são controlados por RLS).
DO $$
DECLARE
  t text;
  f regprocedure;
BEGIN
  FOREACH t IN ARRAY ARRAY['organizations','organization_members','employees','companies',
    'work_schedules','branches','time_punches','company_nsr_counters','punch_rejected_attempts',
    'employee_invitations','punch_adjustments','holidays','monthly_timesheets','time_bank_entries',
    'on_call_shifts','vacation_requests','fiscal_export_logs'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, PUBLIC',t);
    EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM authenticated',t);
  END LOOP;
  -- Supabase também pode conceder EXECUTE diretamente a anon via privilégios padrão.
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN (
      'has_org_role','is_org_member','register_punch','log_rejected_punch_attempt',
      'request_punch_adjustment','review_punch_adjustment','cancel_punch_adjustment',
      'create_employee_invitation','claim_employee_invitation','closure_revision','close_monthly_timesheet',
      'sign_monthly_timesheet','request_vacation','review_vacation_request','cancel_vacation_request',
      'is_rest_or_holiday_for_employee','init_company_nsr_counter')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon, PUBLIC',f);
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.init_company_nsr_counter() FROM authenticated;
-- Consultas diretas ao calendário seguem a RLS do solicitante.
ALTER FUNCTION public.is_rest_or_holiday_for_employee(uuid,date) SECURITY INVOKER;
GRANT EXECUTE ON FUNCTION public.is_rest_or_holiday_for_employee(uuid,date) TO authenticated;

-- Uma participação administrativa independe de contrato de trabalho. Para employee,
-- o último vínculo inativo encerra o acesso inclusive a dados compartilhados.
CREATE OR REPLACE FUNCTION public.has_org_role(p_org_id uuid, p_roles text[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.organization_members m
    JOIN public.organizations o ON o.id=m.organization_id AND o.active
    WHERE m.organization_id=p_org_id AND m.user_id=(SELECT auth.uid())
      AND m.active AND m.role=ANY(p_roles)
      AND (m.role <> 'employee' OR EXISTS (
        SELECT FROM public.employees e WHERE e.organization_id=m.organization_id
          AND e.user_id=m.user_id AND e.active
      ))
  )
$$;

CREATE OR REPLACE FUNCTION public.is_org_member(p_org_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.has_org_role(p_org_id, ARRAY['owner','admin','hr','manager','employee'])
$$;

ALTER POLICY org_members_select_privileged_or_self ON public.organization_members USING (
  public.has_org_role(organization_id, ARRAY['owner','admin','hr','manager'])
  OR (user_id=(SELECT auth.uid()) AND active AND public.is_org_member(organization_id))
);
ALTER POLICY employees_select_privileged_or_self ON public.employees USING (
  public.has_org_role(organization_id, ARRAY['owner','admin','hr','manager'])
  OR (active AND user_id=(SELECT auth.uid()) AND public.is_org_member(organization_id))
);

-- Tanto a linha anterior quanto a nova precisam respeitar a hierarquia.
-- Não há edição direta de proprietários, do próprio papel ou dos identificadores.
ALTER POLICY org_members_insert_owner_admin ON public.organization_members WITH CHECK (
  user_id <> (SELECT auth.uid()) AND (
    public.has_org_role(organization_id, ARRAY['owner'])
    OR (role IN ('hr','manager','employee') AND public.has_org_role(organization_id, ARRAY['admin']))
  )
);
ALTER POLICY org_members_update_owner_admin ON public.organization_members USING (
  user_id <> (SELECT auth.uid()) AND role <> 'owner' AND (
    public.has_org_role(organization_id, ARRAY['owner'])
    OR (role IN ('hr','manager','employee') AND public.has_org_role(organization_id, ARRAY['admin']))
  )
) WITH CHECK (
  user_id <> (SELECT auth.uid()) AND (
    public.has_org_role(organization_id, ARRAY['owner'])
    OR (role IN ('hr','manager','employee') AND public.has_org_role(organization_id, ARRAY['admin']))
  )
);
ALTER POLICY employees_insert_admin_hr ON public.employees WITH CHECK (
  user_id IS NULL AND public.has_org_role(organization_id, ARRAY['owner','admin','hr'])
);

-- Não permitir mover registros entre duas organizações administradas pela mesma conta.
REVOKE UPDATE ON public.organization_members, public.employees, public.organizations,
  public.companies, public.branches, public.work_schedules, public.holidays,
  public.on_call_shifts FROM authenticated;
GRANT UPDATE(role,active) ON public.organization_members TO authenticated;
GRANT UPDATE(full_name, branch_id, work_schedule_id, geofence_mode_override, active, terminated_at)
  ON public.employees TO authenticated;
GRANT UPDATE(name,slug,active) ON public.organizations TO authenticated;
GRANT UPDATE(legal_name,trade_name,time_bank_policy,active) ON public.companies TO authenticated;
GRANT UPDATE(name, timezone, latitude, longitude, geofence_radius_meters, geofence_mode, active)
  ON public.branches TO authenticated;
GRANT UPDATE(name,schedule_type,daily_expected_minutes,break_minutes,entry_time,exit_time,
  tolerance_per_punch_minutes,tolerance_daily_minutes,config,active) ON public.work_schedules TO authenticated;
GRANT UPDATE(name,branch_id,holiday_date) ON public.holidays TO authenticated;
GRANT UPDATE(status) ON public.on_call_shifts TO authenticated;
ALTER POLICY on_call_shifts_update_privileged ON public.on_call_shifts
  USING (status='SCHEDULED' AND public.has_org_role(organization_id, ARRAY['owner','admin','hr','manager']))
  WITH CHECK (status='CANCELLED' AND public.has_org_role(organization_id, ARRAY['owner','admin','hr','manager']));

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

  -- O convite nunca reativa uma participação suspensa, mesmo com um novo contrato.
  PERFORM 1 FROM public.organizations WHERE id=v_emp.organization_id AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORGANIZATION_INACTIVE' USING ERRCODE='42501';
  END IF;

  -- Vincula user_id ao colaborador
  UPDATE public.employees
     SET user_id = v_user_id
   WHERE id = v_emp.id;

  -- Garante participacao na organizacao como employee (nunca rebaixa papel superior existente!)
  INSERT INTO public.organization_members (organization_id, user_id, role, active)
  VALUES (v_emp.organization_id, v_user_id, 'employee', true)
  ON CONFLICT (organization_id, user_id)
  DO NOTHING;

  PERFORM 1 FROM public.organization_members
    WHERE organization_id=v_emp.organization_id AND user_id=v_user_id AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MEMBERSHIP_REVOKED: participação suspensa' USING ERRCODE='42501';
  END IF;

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

  IF v_adj.requested_by_user_id IS DISTINCT FROM v_user_id
     OR NOT public.is_org_member(v_adj.organization_id)
     OR NOT EXISTS (SELECT FROM public.employees e WHERE e.id=v_adj.employee_id AND e.active
       AND (e.user_id=v_user_id OR public.has_org_role(e.organization_id, ARRAY['owner','admin','hr','manager']))) THEN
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
  IF v_req.requested_by_user_id IS DISTINCT FROM v_user_id
     OR NOT public.is_org_member(v_req.organization_id)
     OR NOT EXISTS (SELECT FROM public.employees e WHERE e.id=v_req.employee_id AND e.active
       AND (e.user_id=v_user_id OR public.has_org_role(e.organization_id, ARRAY['owner','admin','hr','manager']))) THEN
    RAISE EXCEPTION 'FORBIDDEN: only the requester can cancel' USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'ALREADY_REVIEWED' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.vacation_requests SET status = 'CANCELLED' WHERE id = v_req.id;
  RETURN jsonb_build_object('id', v_req.id, 'status', 'CANCELLED');
END;
$$;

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
   WHERE e.id = v_ts.employee_id AND e.active AND e.organization_id=v_ts.organization_id
     AND public.is_org_member(e.organization_id)
   FOR SHARE;

  IF NOT FOUND OR v_emp.user_id IS DISTINCT FROM v_user_id THEN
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
     JOIN public.companies c ON c.id=e.company_id AND c.active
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
      JOIN public.organizations o ON o.id=e.organization_id AND o.active
      JOIN public.companies c ON c.id=e.company_id AND c.active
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
      JOIN public.organizations o ON o.id=e.organization_id AND o.active
      JOIN public.companies c ON c.id=e.company_id AND c.active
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

-- Remover privilégios de tabela que nenhuma política utiliza.
REVOKE INSERT, DELETE ON public.organizations FROM authenticated;
REVOKE DELETE ON public.branches, public.companies, public.employees,
  public.on_call_shifts, public.organization_members, public.work_schedules FROM authenticated;
REVOKE UPDATE, DELETE ON public.fiscal_export_logs FROM authenticated;
