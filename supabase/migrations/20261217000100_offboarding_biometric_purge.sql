-- Migration (Fase 5A · auditoria A07-01): desligamento elimina biometria e PIN do kiosk.
--
-- Antes: inativar o colaborador (employees.active = false) mantinha o template
-- biométrico e o consentimento GRANTED, e o painel deixava de listar o inativo para
-- revogação. Agora, na MESMA transação da inativação:
--   * o consentimento GRANTED vira REVOKED (motivo DESLIGAMENTO, autor = auth.uid());
--   * o template biométrico é eliminado (LGPD Art. 16: término do tratamento);
--   * o PIN do kiosk é eliminado (minimização, Art. 6º III).
-- Marcações, espelhos, registros fiscais e o termo de consentimento são preservados
-- (obrigação legal). A trilha LGPD_CONSENT_REVOKED sai pelas triggers de auditoria.
--
-- Guardas BEFORE INSERT/UPDATE impedem novo consentimento, template ou PIN para
-- colaborador inativo. O SELECT ... FOR SHARE espera uma inativação em andamento e
-- reavalia a linha já atualizada, fechando a corrida concessão × desligamento.

CREATE SCHEMA IF NOT EXISTS np_lgpd;
REVOKE ALL ON SCHEMA np_lgpd FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1. Rotina de eliminação (usada pela trigger e pela regularização)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION np_lgpd.purge_employee_biometrics(
  p_employee_id uuid,
  p_actor_user_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_templates integer;
  v_consents integer;
  v_pins integer;
BEGIN
  -- Mesmo lock de revoke_biometric_consent/enroll_biometric_template: serializa com o cadastro.
  PERFORM pg_advisory_xact_lock(hashtextextended('biometric:' || p_employee_id::text, 0));

  DELETE FROM public.employee_biometric_templates WHERE employee_id = p_employee_id;
  GET DIAGNOSTICS v_templates = ROW_COUNT;

  UPDATE public.biometric_consents
     SET status = 'REVOKED',
         revoked_at = now(),
         revoked_by_user_id = p_actor_user_id,
         revocation_reason = p_reason
   WHERE employee_id = p_employee_id
     AND status = 'GRANTED';
  GET DIAGNOSTICS v_consents = ROW_COUNT;

  DELETE FROM public.employee_totem_pins WHERE employee_id = p_employee_id;
  GET DIAGNOSTICS v_pins = ROW_COUNT;

  RETURN jsonb_build_object(
    'employee_id', p_employee_id,
    'templates_deleted', v_templates,
    'consents_revoked', v_consents,
    'pins_deleted', v_pins
  );
END;
$$;

-- ---------------------------------------------------------------------
-- 2. Trigger: inativação dispara a eliminação na mesma transação
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION np_lgpd.on_employee_inactivated()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM np_lgpd.purge_employee_biometrics(NEW.id, (SELECT auth.uid()), 'DESLIGAMENTO');
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_employees_offboarding_purge
  AFTER UPDATE OF active ON public.employees
  FOR EACH ROW
  WHEN (OLD.active AND NOT NEW.active)
  EXECUTE FUNCTION np_lgpd.on_employee_inactivated();

-- ---------------------------------------------------------------------
-- 3. Guardas: nada de biometria/PIN para colaborador inativo
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION np_lgpd.require_active_employee()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active boolean;
BEGIN
  -- Só a concessão (status GRANTED) exige vínculo ativo; a revogação sempre é permitida.
  IF TG_TABLE_NAME = 'biometric_consents' THEN
    IF to_jsonb(NEW) ->> 'status' IS DISTINCT FROM 'GRANTED' THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT e.active INTO v_active
    FROM public.employees e
   WHERE e.id = NEW.employee_id
     FOR SHARE;

  IF NOT COALESCE(v_active, false) THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: colaborador desligado não pode ter biometria ou PIN'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_biometric_consents_require_active
  BEFORE INSERT OR UPDATE ON public.biometric_consents
  FOR EACH ROW EXECUTE FUNCTION np_lgpd.require_active_employee();

CREATE TRIGGER trg_biometric_templates_require_active
  BEFORE INSERT OR UPDATE ON public.employee_biometric_templates
  FOR EACH ROW EXECUTE FUNCTION np_lgpd.require_active_employee();

CREATE TRIGGER trg_employee_totem_pins_require_active
  BEFORE INSERT OR UPDATE ON public.employee_totem_pins
  FOR EACH ROW EXECUTE FUNCTION np_lgpd.require_active_employee();

-- ---------------------------------------------------------------------
-- 4. Regularização dos inativos anteriores a esta migration
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION np_lgpd.purge_inactive_employee_biometrics()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_employee_id uuid;
  v_count integer := 0;
BEGIN
  FOR v_employee_id IN
    SELECT e.id
      FROM public.employees e
     WHERE NOT e.active
       AND (
         EXISTS (SELECT 1 FROM public.employee_biometric_templates t WHERE t.employee_id = e.id)
         OR EXISTS (SELECT 1 FROM public.biometric_consents c WHERE c.employee_id = e.id AND c.status = 'GRANTED')
         OR EXISTS (SELECT 1 FROM public.employee_totem_pins p WHERE p.employee_id = e.id)
       )
     ORDER BY e.id
  LOOP
    PERFORM np_lgpd.purge_employee_biometrics(v_employee_id, NULL, 'DESLIGAMENTO_REGULARIZACAO');
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION np_lgpd.purge_employee_biometrics(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION np_lgpd.on_employee_inactivated() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION np_lgpd.require_active_employee() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION np_lgpd.purge_inactive_employee_biometrics() FROM PUBLIC, anon, authenticated, service_role;

SELECT np_lgpd.purge_inactive_employee_biometrics();
