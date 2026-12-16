-- Registration is provisioned only after documentary verification by the operator.
-- No default or inferred INPI number. Existing organizations remain in setup mode.
CREATE TABLE public.rep_registrations (
  company_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  inpi text NOT NULL CHECK(inpi ~ '^51(19|20)[0-9]{9}$'),
  inpi_document_sha256 text NOT NULL CHECK(inpi_document_sha256 ~ '^[a-f0-9]{64}$'),
  developer_id text NOT NULL CHECK(public.is_valid_cnpj(developer_id) OR public.is_valid_cpf(developer_id)),
  ptrp_developer_id text NOT NULL CHECK(public.is_valid_cnpj(ptrp_developer_id) OR public.is_valid_cpf(ptrp_developer_id)),
  cno text CHECK(cno ~ '^[0-9]{12}$'),
  service_location text NOT NULL CHECK(length(trim(service_location)) BETWEEN 1 AND 100),
  zone text NOT NULL,
  verified_from date NOT NULL,
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,organization_id) REFERENCES public.companies(id,organization_id)
);
ALTER TABLE public.rep_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rep_registrations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.rep_registrations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rep_registrations TO authenticated;
GRANT SELECT,INSERT ON public.rep_registrations TO service_role;
CREATE POLICY rep_registration_read ON public.rep_registrations FOR SELECT TO authenticated
  USING(public.has_org_role(organization_id,ARRAY['owner','admin','hr']));
CREATE INDEX rep_registration_org ON public.rep_registrations(organization_id);

-- Separate operator mapping for administrative accounts that do not have an employment.
CREATE TABLE np_fiscal.operators(
  organization_id uuid NOT NULL,
  user_id uuid NOT NULL,
  cpf text NOT NULL CHECK(public.is_valid_cpf(cpf)),
  PRIMARY KEY(organization_id,user_id),
  FOREIGN KEY(organization_id,user_id) REFERENCES public.organization_members(organization_id,user_id)
);
CREATE FUNCTION np_fiscal.operator_cpf(org uuid, actor uuid) RETURNS text
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE result text;
BEGIN
  SELECT CASE WHEN count(DISTINCT cpf)=1 THEN min(cpf) END INTO result FROM (
    SELECT cpf FROM np_fiscal.operators WHERE organization_id=org AND user_id=actor
    UNION SELECT trim(cpf) FROM public.employees WHERE organization_id=org AND user_id=actor AND active
  ) u;
  IF result IS NULL OR NOT EXISTS(SELECT FROM public.organization_members
    WHERE user_id=actor AND organization_id=org AND active AND role IN ('owner','admin','hr')) THEN
    RAISE EXCEPTION 'FISCAL_ACTOR_REQUIRED: confirme o CPF do responsável';
  END IF;
  RETURN result;
END;
$$;

-- Responsible CPF used for initial inclusion. Later changes always use the caller.
ALTER TABLE public.rep_registrations ADD COLUMN registered_by uuid NOT NULL REFERENCES auth.users(id);
CREATE FUNCTION np_fiscal.enroll() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor text; c public.companies; e public.employees;
BEGIN
  SELECT * INTO STRICT c FROM public.companies WHERE id=NEW.company_id FOR UPDATE;
  actor:=np_fiscal.operator_cpf(c.organization_id,NEW.registered_by);
  PERFORM np_fiscal.record_event(c.id,2,NEW.zone,jsonb_build_object(
    'actorCpf',actor,'cnpj',trim(c.cnpj),'legalName',c.legal_name,'location',NEW.service_location,'cno',NEW.cno));
  FOR e IN SELECT * FROM public.employees WHERE company_id=c.id AND active ORDER BY id LOOP
    PERFORM np_fiscal.record_event(c.id,5,NEW.zone,jsonb_build_object(
      'actorCpf',actor,'cpf',trim(e.cpf),'name',e.full_name,'operation','I'));
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER capture_enrollment AFTER INSERT ON public.rep_registrations
  FOR EACH ROW EXECUTE FUNCTION np_fiscal.enroll();

CREATE FUNCTION np_fiscal.on_directory_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE reg public.rep_registrations; company uuid; actor text;
BEGIN
  IF TG_TABLE_NAME='companies' THEN company:=NEW.id; ELSE company:=NEW.company_id; END IF;
  SELECT * INTO reg FROM public.rep_registrations WHERE company_id=company;
  IF NOT FOUND THEN RETURN NEW; END IF;
  actor:=np_fiscal.operator_cpf(reg.organization_id,auth.uid());
  IF TG_TABLE_NAME='companies' THEN
    PERFORM np_fiscal.record_event(company,2,reg.zone,jsonb_build_object(
      'actorCpf',actor,'cnpj',trim(NEW.cnpj),'legalName',NEW.legal_name,'location',reg.service_location,'cno',reg.cno));
  ELSE
    PERFORM np_fiscal.record_event(company,5,reg.zone,jsonb_build_object(
      'actorCpf',actor,'cpf',trim(NEW.cpf),'name',NEW.full_name,
      'operation',CASE WHEN NOT NEW.active THEN 'E' WHEN TG_OP='INSERT' OR NOT OLD.active THEN 'I' ELSE 'A' END));
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER capture_employer AFTER UPDATE OF legal_name,trade_name,active ON public.companies
  FOR EACH ROW EXECUTE FUNCTION np_fiscal.on_directory_change();
CREATE TRIGGER capture_employee AFTER INSERT OR UPDATE OF full_name,branch_id,work_schedule_id,
  active,terminated_at,geofence_mode_override,esocial_registration ON public.employees
  FOR EACH ROW EXECUTE FUNCTION np_fiscal.on_directory_change();
NOTIFY pgrst,'reload schema';
