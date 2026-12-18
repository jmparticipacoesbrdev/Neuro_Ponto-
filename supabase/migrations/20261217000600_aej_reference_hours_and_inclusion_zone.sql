-- A08-02: matriz fiscal do AEJ (leiaute 002, Portaria 671).
--
-- 1. Registro 04: hrEntrada01 e hrSaida01 são obrigatórios. Toda escala passa a declarar um
--    horário de referência, inclusive a flexível (o cálculo continua flexível; o horário só
--    alimenta o registro 04). Gatilho em vez de CHECK: escalas antigas sem horário continuam
--    podendo ser renomeadas ou desativadas, e o AEJ recusa com mensagem que nomeia o vínculo.
--
-- 2. Inclusão manual: o fuso da marcação incluída é congelado na aprovação. Usa o fuso
--    capturado da batida do colaborador mais próxima (até 16 h, a janela do turno); sem
--    batida próxima, o fuso da filial atual. Antes, o fechamento e o AEJ usavam o fuso da
--    filial no momento do fechamento, errado quando a filial ou o fuso mudavam no mês.
--    Inclusões antigas ficam com NULL e mantêm o comportamento anterior.

-- 1. Horário de referência obrigatório --------------------------------------------------

CREATE FUNCTION public.guard_work_schedule_reference_hours()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.entry_time IS NULL OR NEW.exit_time IS NULL THEN
    RAISE EXCEPTION 'SCHEDULE_REFERENCE_HOURS_REQUIRED: entry_time and exit_time are required (AEJ record 04)'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_work_schedule_reference_hours() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_work_schedules_reference_hours
  BEFORE INSERT OR UPDATE OF entry_time, exit_time, schedule_type ON public.work_schedules
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_work_schedule_reference_hours();

-- 2. Fuso congelado da inclusão ---------------------------------------------------------

ALTER TABLE public.punch_adjustments ADD COLUMN time_zone text NULL;

COMMENT ON COLUMN public.punch_adjustments.time_zone IS
  'A08-02: fuso IANA da marcação incluída, congelado na aprovação. NULL em inclusões anteriores.';

-- SECURITY DEFINER: quem aprova (RH/gestor) pode não enxergar rep_fiscal_records do
-- colaborador pela RLS; a leitura fica restrita ao próprio colaborador do ajuste.
CREATE FUNCTION public.freeze_adjustment_time_zone()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.time_zone := NULL;
    RETURN NEW;
  END IF;

  NEW.time_zone := OLD.time_zone;

  IF NEW.adjustment_type = 'INCLUDE_PUNCH'
     AND OLD.status = 'PENDING'
     AND NEW.status = 'APPROVED'
     AND NEW.requested_punched_at IS NOT NULL THEN
    SELECT r.zone INTO v_zone
      FROM public.time_punches tp
      JOIN public.rep_fiscal_records r ON r.punch_id = tp.id AND r.kind = 7
     WHERE tp.employee_id = NEW.employee_id
       AND tp.punched_at BETWEEN NEW.requested_punched_at - interval '16 hours'
                             AND NEW.requested_punched_at + interval '16 hours'
     ORDER BY abs(extract(epoch FROM tp.punched_at - NEW.requested_punched_at)), tp.punched_at, tp.id
     LIMIT 1;

    IF v_zone IS NULL THEN
      SELECT b.timezone INTO STRICT v_zone
        FROM public.employees e
        JOIN public.branches b ON b.id = e.branch_id
       WHERE e.id = NEW.employee_id;
    END IF;

    NEW.time_zone := v_zone;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.freeze_adjustment_time_zone() FROM PUBLIC, anon, authenticated, service_role;

-- Nome ordenado depois de trg_punch_adjustments_closed_period e trg_punch_adjustments_guard:
-- só congela o fuso quando a transição já passou pelas travas.
CREATE TRIGGER trg_punch_adjustments_time_zone
  BEFORE INSERT OR UPDATE ON public.punch_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION public.freeze_adjustment_time_zone();

-- 3. Competência do desligamento -----------------------------------------------------------
--
-- O AEJ exige o espelho fechado de todo vínculo ativo em algum dia da competência. Com
-- closure_revision restrita a vínculos ativos, o mês do desligamento nunca podia ser fechado
-- (antes do fim do mês ele ainda está aberto; depois o vínculo já está inativo) e o AEJ da
-- empresa ficava bloqueado naquela competência. Agora o vínculo desligado pode ser fechado
-- até a competência que contém a data de saída; competências posteriores são recusadas.

CREATE OR REPLACE FUNCTION public.closure_revision(p_employee_id uuid) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.revision::text || ':' || r.revision::text FROM public.employees e
    JOIN np_closure.revisions o ON o.scope = 'org:' || e.organization_id
    JOIN np_closure.revisions r ON r.scope = 'emp:' || e.id
    WHERE e.id = p_employee_id AND (e.active OR e.terminated_at IS NOT NULL)
      AND public.has_org_role(e.organization_id, ARRAY['owner','admin','hr']);
$$;

CREATE FUNCTION public.guard_closure_after_termination()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.employees e
     WHERE e.id = NEW.employee_id
       AND NOT e.active
       AND (e.terminated_at IS NULL OR NEW.period_start > e.terminated_at)
  ) THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: competência posterior ao desligamento' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_closure_after_termination() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_monthly_timesheets_after_termination
  BEFORE INSERT ON public.monthly_timesheets
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_closure_after_termination();
