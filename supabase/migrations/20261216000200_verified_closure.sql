-- Only the application server and the verification function share this key.
CREATE SCHEMA np_closure;
REVOKE ALL ON SCHEMA np_closure FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE np_closure.signing_key (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  secret bytea NOT NULL CHECK (octet_length(secret) = 32)
);
INSERT INTO np_closure.signing_key(secret) VALUES (extensions.gen_random_bytes(32));

-- Separate employee facts from shared configuration to avoid serializing punches
-- across an entire organization. A rollback also rolls back its revision.
CREATE TABLE np_closure.revisions (
  scope text PRIMARY KEY,
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO np_closure.revisions(scope)
SELECT 'org:' || id FROM public.organizations UNION ALL SELECT 'emp:' || id FROM public.employees;

CREATE FUNCTION np_closure.bump_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  previous text;
  current_scope text;
BEGIN
  IF TG_OP <> 'INSERT' THEN previous := TG_ARGV[0] || (to_jsonb(OLD)->>TG_ARGV[1]); END IF;
  IF TG_OP <> 'DELETE' THEN current_scope := TG_ARGV[0] || (to_jsonb(NEW)->>TG_ARGV[1]); END IF;
  INSERT INTO np_closure.revisions(scope)
    SELECT DISTINCT x FROM unnest(ARRAY[previous,current_scope]) x WHERE x IS NOT NULL ORDER BY x
    ON CONFLICT(scope) DO UPDATE SET revision = excluded.revision;
  RETURN NULL;
END;
$$;

DO $$
DECLARE t text;
BEGIN
  CREATE TRIGGER closure_revision AFTER INSERT OR UPDATE ON public.organizations
    FOR EACH ROW EXECUTE FUNCTION np_closure.bump_revision('org:', 'id');
  CREATE TRIGGER closure_revision AFTER INSERT OR UPDATE ON public.employees
    FOR EACH ROW EXECUTE FUNCTION np_closure.bump_revision('emp:', 'id');
  FOREACH t IN ARRAY ARRAY['branches','work_schedules','companies','holidays','organization_members'] LOOP
    EXECUTE format('CREATE TRIGGER closure_revision AFTER INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION np_closure.bump_revision(''org:'', ''organization_id'')', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['time_punches','punch_adjustments','vacation_requests','on_call_shifts','time_bank_entries','monthly_timesheets'] LOOP
    EXECUTE format('CREATE TRIGGER closure_revision AFTER INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION np_closure.bump_revision(''emp:'', ''employee_id'')', t);
  END LOOP;
END;
$$;

CREATE FUNCTION public.closure_revision(p_employee_id uuid) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.revision::text || ':' || r.revision::text FROM public.employees e
    JOIN np_closure.revisions o ON o.scope = 'org:' || e.organization_id
    JOIN np_closure.revisions r ON r.scope = 'emp:' || e.id
    WHERE e.id = p_employee_id AND e.active
      AND public.has_org_role(e.organization_id, ARRAY['owner','admin','hr']);
$$;
REVOKE ALL ON FUNCTION public.closure_revision(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.closure_revision(uuid) TO authenticated;

-- Preserve the original atomic writer, but remove all direct API access.
ALTER FUNCTION public.close_monthly_timesheet(uuid,text,date,date,jsonb,jsonb,text,jsonb)
  SET SCHEMA np_closure;
REVOKE ALL ON FUNCTION np_closure.close_monthly_timesheet(uuid,text,date,date,jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.close_monthly_timesheet(
  p_employee_id uuid, p_reference_month text, p_snapshot text, p_totals text,
  p_timesheet_hash text, p_proof text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  emp public.employees%ROWTYPE;
  first_day date;
  last_day date;
  snapshot jsonb;
  totals jsonb;
  entries jsonb;
  digest_hex text;
  proof text;
  opening bigint;
  credit bigint;
  debit bigint;
  payout bigint;
  policy text;
  day_key text;
  summed bigint;
  hours50 bigint;
  hours100 bigint;
BEGIN
  IF public.closure_revision(p_employee_id) IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: fechamento não autorizado' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT emp FROM public.employees WHERE id = p_employee_id FOR UPDATE;
  IF p_reference_month IS NULL OR p_reference_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'INVALID_MONTH';
  END IF;
  first_day := (p_reference_month || '-01')::date;
  last_day := (first_day + interval '1 month - 1 day')::date;
  digest_hex := encode(extensions.digest(emp.organization_id::text || '|' || emp.company_id || '|' ||
    emp.id || '|' || p_reference_month || '|' || p_totals || '|' || p_snapshot, 'sha256'), 'hex');
  SELECT encode(extensions.hmac(convert_to('closure-v1|' || auth.uid() || '|' || digest_hex,'UTF8'),
    secret, 'sha256'),'hex') INTO STRICT proof FROM np_closure.signing_key;
  IF proof IS NULL OR digest_hex IS DISTINCT FROM p_timesheet_hash OR proof IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_CLOSURE_PROOF: falha de integridade' USING ERRCODE='42501';
  END IF;
  snapshot := p_snapshot::jsonb;
  totals := p_totals::jsonb;
  entries := snapshot->'bankEntries';

  -- Lock company before revisions, as the original writer also locks the company.
  SELECT time_bank_policy INTO STRICT policy FROM public.companies WHERE id = emp.company_id FOR UPDATE;
  PERFORM 1 FROM np_closure.revisions WHERE scope = 'org:' || emp.organization_id FOR SHARE;
  PERFORM 1 FROM np_closure.revisions WHERE scope = 'emp:' || emp.id FOR UPDATE;
  IF snapshot->>'revision' IS NULL OR snapshot->>'revision' IS DISTINCT FROM public.closure_revision(emp.id) THEN
    RAISE EXCEPTION 'STALE_CLOSURE: dados alterados, recalcule a competência';
  END IF;
  IF jsonb_typeof(entries) IS DISTINCT FROM 'array' OR jsonb_typeof(snapshot->'days') IS DISTINCT FROM 'array'
     OR jsonb_array_length(snapshot->'days') IS DISTINCT FROM last_day - first_day + 1
     OR EXISTS (SELECT FROM jsonb_array_elements(snapshot->'days') WITH ORDINALITY d(v,i)
       WHERE v->>'shiftDate' IS DISTINCT FROM to_char(first_day + (i::int - 1),'YYYY-MM-DD')) THEN
    RAISE EXCEPTION 'INVALID_SNAPSHOT: dias incompletos';
  END IF;

  FOREACH day_key IN ARRAY ARRAY['workedClockMinutes','expectedMinutes','nightClockMinutes',
    'nightExtensionMinutes','nightReductionMinutes','totalComputedMinutes','deficitMinutes',
    'excusedMinutes','intrajornadaDeficitMinutes'] LOOP
    SELECT sum((v->>day_key)::int) INTO summed FROM jsonb_array_elements(snapshot->'days') v;
    IF summed IS NULL OR summed IS DISTINCT FROM (totals->>day_key)::bigint THEN
      RAISE EXCEPTION 'INVALID_TOTALS: %', day_key;
    END IF;
  END LOOP;
  SELECT coalesce(sum((v->>'overtimeMinutes')::int) FILTER (WHERE NOT (v->'flags' ? 'WORK_ON_REST_DAY')),0),
         coalesce(sum((v->>'overtimeMinutes')::int) FILTER (WHERE v->'flags' ? 'WORK_ON_REST_DAY'),0)
    INTO hours50,hours100 FROM jsonb_array_elements(snapshot->'days') v;
  SELECT coalesce(sum(minutes),0) INTO opening FROM public.time_bank_entries
    WHERE employee_id=emp.id AND reference_month < p_reference_month;
  SELECT coalesce(sum((v->>'minutes')::int) FILTER (WHERE v->>'entry_type'='CREDIT'),0),
         -coalesce(sum((v->>'minutes')::int) FILTER (WHERE v->>'entry_type'='DEBIT'),0),
         -coalesce(sum((v->>'minutes')::int) FILTER (WHERE v->>'entry_type'='EXPIRATION_PAYOUT'),0)
    INTO credit,debit,payout FROM jsonb_array_elements(entries) v;
  IF NOT coalesce(
    totals->>'timeBankPolicy' = policy
    AND hours50 = (totals->>'overtime50Minutes')::bigint
    AND hours100 = (totals->>'overtime100Minutes')::bigint
    AND hours100 = (totals->>'payrollOvertime100Minutes')::bigint
    AND opening = (totals->>'openingBankBalanceMinutes')::bigint
    AND opening + credit - debit - payout = (totals->>'closingBankBalanceMinutes')::bigint
    AND payout = (totals->>'expiredPayoutMinutes')::bigint
    AND hours50 - credit + payout = (totals->>'payrollOvertime50Minutes')::bigint
    AND (totals->>'deficitMinutes')::bigint - debit = (totals->>'payrollDeficitMinutes')::bigint
    AND (CASE WHEN policy='NONE' THEN jsonb_array_length(entries)=0
         ELSE credit=hours50 AND debit=(totals->>'deficitMinutes')::bigint END)
    AND NOT EXISTS (SELECT FROM jsonb_array_elements(entries) v WHERE v->>'entry_type' NOT IN
       ('CREDIT','DEBIT','EXPIRATION_PAYOUT') OR (v->>'expires_at')::date IS DISTINCT FROM
       CASE WHEN v->>'entry_type'='CREDIT' THEN
         (last_day + CASE policy WHEN 'BANK_6M' THEN interval '6 months' ELSE interval '12 months' END)::date END)
    AND (snapshot->'onCall'->'standbyEquivalentPayMinutes') = totals->'standbyEquivalentPayMinutes'
    AND (snapshot->'onCall'->'standbyMinutes') = totals->'standbyMinutes'
    AND (snapshot->'onCall'->'activatedWorkedMinutes') = totals->'activatedWorkedMinutes'
    AND (snapshot->'onCall'->'interjornadaDeficitMinutes') = totals->'interjornadaDeficitMinutes'
    AND (snapshot->'onCall'->>'totalScheduledMinutes')::int =
        (totals->>'standbyMinutes')::int + (totals->>'activatedWorkedMinutes')::int
    AND round((totals->>'standbyMinutes')::numeric / 3) = (totals->>'standbyEquivalentPayMinutes')::int
    AND (totals->>'incompleteDaysCount')::int = (SELECT count(*) FROM jsonb_array_elements(snapshot->'days') d
      WHERE d->>'status'='INCOMPLETE_PUNCHES')
    AND (totals->>'adjustedDaysCount')::int = (SELECT count(*) FROM jsonb_array_elements(snapshot->'days') d
      WHERE d->'flags' ? 'HAS_ADJUSTMENTS'),
    false) THEN RAISE EXCEPTION 'INVALID_LEDGER: divergência no banco de horas'; END IF;

  RETURN np_closure.close_monthly_timesheet(emp.id,p_reference_month,first_day,last_day,
    snapshot,totals,digest_hex,entries);
END;
$$;
REVOKE ALL ON FUNCTION public.close_monthly_timesheet(uuid,text,text,text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.close_monthly_timesheet(uuid,text,text,text,text,text) TO authenticated;
