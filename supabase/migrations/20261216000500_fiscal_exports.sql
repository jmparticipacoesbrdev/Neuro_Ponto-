-- Fiscal mirror: never modify the original punch, NSR, receipt or internal digest.
CREATE SCHEMA np_fiscal;
REVOKE ALL ON SCHEMA np_fiscal FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE public.rep_fiscal_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  nsr bigint NOT NULL CHECK(nsr>0),
  kind smallint NOT NULL CHECK(kind IN (2,4,5,6,7)),
  local_day date NOT NULL,
  occurred_at timestamptz NOT NULL,
  zone text NOT NULL,
  punch_id uuid UNIQUE REFERENCES public.time_punches(id),
  employee_id uuid,
  details jsonb NOT NULL,
  previous_hash text,
  fiscal_hash text,
  reconstructed boolean NOT NULL DEFAULT false,
  UNIQUE(company_id, nsr),
  FOREIGN KEY(company_id, organization_id) REFERENCES public.companies(id, organization_id),
  FOREIGN KEY(employee_id,company_id,organization_id) REFERENCES public.employees(id,company_id,organization_id),
  CHECK((kind=7 AND punch_id IS NOT NULL AND employee_id IS NOT NULL AND fiscal_hash IS NOT NULL)
     OR (kind<>7 AND punch_id IS NULL AND fiscal_hash IS NULL))
);
CREATE INDEX rep_records_period ON public.rep_fiscal_records(company_id,local_day,nsr);
CREATE INDEX rep_records_chain ON public.rep_fiscal_records(company_id,nsr DESC) WHERE kind=7;
ALTER TABLE public.rep_fiscal_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rep_fiscal_records FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.rep_fiscal_records FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rep_fiscal_records TO authenticated,service_role;
CREATE POLICY fiscal_read ON public.rep_fiscal_records FOR SELECT TO authenticated
  USING(public.has_org_role(organization_id,ARRAY['owner','admin','hr']));
CREATE TRIGGER immutable_fiscal_records BEFORE UPDATE OR DELETE ON public.rep_fiscal_records
  FOR EACH ROW EXECUTE FUNCTION public.prevent_fiscal_export_logs_mutation();
CREATE TRIGGER no_truncate_records BEFORE TRUNCATE ON public.rep_fiscal_records
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_fiscal_export_logs_mutation();

CREATE FUNCTION np_fiscal.dh(instant timestamptz, zone text) RETURNS text
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT to_char(instant AT TIME ZONE zone,'YYYY-MM-DD"T"HH24:MI:00') ||
    CASE WHEN minutes<0 THEN '-' ELSE '+' END ||
    lpad((abs(minutes)/60)::text,2,'0') || lpad((abs(minutes)%60)::text,2,'0')
  FROM (SELECT (extract(epoch FROM (instant AT TIME ZONE zone)-(instant AT TIME ZONE 'UTC'))/60)::int minutes) z
$$;

CREATE FUNCTION np_fiscal.capture(p public.time_punches, legacy boolean)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  tz text;
  cpf text;
  prev text;
  body text;
BEGIN
  SELECT b.timezone,trim(e.cpf) INTO STRICT tz,cpf FROM public.employees e
    JOIN public.branches b ON b.id=p.branch_id WHERE e.id=p.employee_id;
  SELECT fiscal_hash INTO prev FROM public.rep_fiscal_records
    WHERE company_id=p.company_id AND kind=7 AND nsr<p.nsr ORDER BY nsr DESC LIMIT 1;
  -- This REP currently accepts online punches only. Both times are the official server instant.
  body := lpad(p.nsr::text,9,'0') || '7' || np_fiscal.dh(p.punched_at,tz) || '0' || cpf ||
    np_fiscal.dh(p.punched_at,tz) || CASE p.source WHEN 'WEB' THEN '02' WHEN 'MOBILE' THEN '01' ELSE '04' END || '0';
  INSERT INTO public.rep_fiscal_records(organization_id,company_id,nsr,kind,local_day,occurred_at,zone,
    punch_id,employee_id,details,previous_hash,fiscal_hash,reconstructed)
  VALUES(p.organization_id,p.company_id,p.nsr,7,(p.punched_at AT TIME ZONE tz)::date,p.punched_at,tz,
    p.id,p.employee_id,jsonb_build_object('cpf',cpf,'source',p.source),prev,
    encode(extensions.digest(body || coalesce(prev,''),'sha256'),'hex'),legacy);
END;
$$;
CREATE FUNCTION np_fiscal.on_punch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM np_fiscal.capture(NEW,false);
  RETURN NEW;
END;
$$;
-- Trigger installation locks out concurrent inserts until backfill commits.
CREATE TRIGGER fiscal_capture AFTER INSERT ON public.time_punches
  FOR EACH ROW EXECUTE FUNCTION np_fiscal.on_punch();
DO $$
DECLARE p public.time_punches;
BEGIN
  FOR p IN SELECT * FROM public.time_punches ORDER BY company_id,nsr LOOP
    PERFORM np_fiscal.capture(p,true);
  END LOOP;
END;
$$;

-- Additional ARP events are submitted by trusted collectors only, using the same NSR counter.
CREATE FUNCTION np_fiscal.record_event(company uuid, kind_no int, tz text, payload jsonb)
RETURNS bigint LANGUAGE plpgsql SET search_path='' AS $$
DECLARE serial_no bigint; instant timestamptz := clock_timestamp();
BEGIN
  IF kind_no NOT IN (2,4,5,6) OR jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_EVENT';
  END IF;
  UPDATE public.company_nsr_counters SET last_nsr=last_nsr+1,updated_at=instant
    WHERE company_id=company RETURNING last_nsr INTO STRICT serial_no;
  INSERT INTO public.rep_fiscal_records(organization_id,company_id,nsr,kind,local_day,occurred_at,zone,details)
    SELECT organization_id,id,serial_no,kind_no,(instant AT TIME ZONE tz)::date,instant,tz,payload
    FROM public.companies WHERE id=company;
  RETURN serial_no;
END;
$$;

-- A fence over the company counter, shared settings and employee versions from stage 1.
CREATE FUNCTION public.fiscal_revision(p_company_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT encode(extensions.digest(concat_ws('|',o.revision,c.id,n.last_nsr,
   (SELECT string_agg(r.revision::text,',' ORDER BY e.id) FROM public.employees e
      JOIN np_closure.revisions r ON r.scope='emp:'||e.id WHERE e.company_id=c.id)), 'sha256'),'hex')
 FROM public.companies c JOIN public.company_nsr_counters n ON n.company_id=c.id
 JOIN np_closure.revisions o ON o.scope='org:'||c.organization_id
 WHERE c.id=p_company_id AND public.has_org_role(c.organization_id,ARRAY['owner','admin','hr'])
$$;

ALTER TABLE public.fiscal_export_logs
  ADD COLUMN company_cnpj text,
  ADD COLUMN rep_inpi text,
  ADD COLUMN signature_sha256 text,
  ADD COLUMN certificate_sha256 text,
  ADD COLUMN layout_version text,
  ADD COLUMN source_revision text,
  ADD COLUMN filename text,
  ADD COLUMN developer_id text;
REVOKE INSERT ON public.fiscal_export_logs FROM authenticated,anon,PUBLIC;
DROP POLICY fiscal_export_logs_insert_admin_hr ON public.fiscal_export_logs;
CREATE TRIGGER no_truncate_logs BEFORE TRUNCATE ON public.fiscal_export_logs
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_fiscal_export_logs_mutation();

CREATE FUNCTION public.audit_fiscal_export(p_manifest text, p_proof text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  m jsonb;
  c public.companies;
  expected text;
  result uuid;
BEGIN
  SELECT encode(extensions.hmac(convert_to('fiscal-v1|'||auth.uid()||'|'||p_manifest,'UTF8'),
    secret,'sha256'),'hex') INTO STRICT expected FROM np_closure.signing_key;
  IF expected IS NULL OR expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_FISCAL_PROOF' USING ERRCODE='42501';
  END IF;
  m:=p_manifest::jsonb;
  SELECT * INTO STRICT c FROM public.companies WHERE id=(m->>'companyId')::uuid;
  IF NOT public.has_org_role(c.organization_id, ARRAY['owner','admin','hr'])
      OR c.organization_id::text IS DISTINCT FROM m->>'organizationId'
      OR trim(c.cnpj) IS DISTINCT FROM m->>'companyCnpj' THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501';
  END IF;
  IF NOT coalesce((m->>'start')::date <= (m->>'end')::date
     AND m->>'fileHash' ~ '^[0-9a-f]{64}$' AND m->>'signatureHash' ~ '^[0-9a-f]{64}$'
     AND m->>'certificateHash' ~ '^[0-9a-f]{64}$' AND m->>'inpi' ~ '^51[0-9]{11}$'
     AND m->>'version'=CASE m->>'type' WHEN 'AFD' THEN '004' WHEN 'AEJ' THEN '002' END
     AND length(m->>'filename')>0 AND length(m->>'developer') IN (11,14), false) THEN
    RAISE EXCEPTION 'INVALID_FISCAL_MANIFEST';
  END IF;
  IF m->>'revision' IS NULL OR public.fiscal_revision(c.id) IS DISTINCT FROM m->>'revision' THEN
    RAISE EXCEPTION 'STALE_FISCAL_DATA';
  END IF;
  INSERT INTO public.fiscal_export_logs(organization_id,company_id,company_cnpj,export_type,
    period_start,period_end,record_count,file_sha256,exported_by_user_id,rep_inpi,
    signature_sha256,certificate_sha256,layout_version,source_revision,filename,developer_id)
  VALUES(c.organization_id,c.id,trim(c.cnpj),m->>'type',(m->>'start')::date,(m->>'end')::date,
    (m->>'count')::int,m->>'fileHash',auth.uid(),m->>'inpi',m->>'signatureHash',
    m->>'certificateHash',m->>'version',m->>'revision',m->>'filename',m->>'developer')
  RETURNING id INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.fiscal_revision(uuid), public.audit_fiscal_export(text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fiscal_revision(uuid), public.audit_fiscal_export(text,text) TO authenticated;
NOTIFY pgrst,'reload schema';

ALTER TABLE public.employees ADD COLUMN esocial_registration text
  CHECK (length(trim(esocial_registration)) BETWEEN 1 AND 30);
GRANT UPDATE(esocial_registration) ON public.employees TO authenticated;
