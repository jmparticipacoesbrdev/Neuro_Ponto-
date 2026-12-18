-- A09-01: férias que tocam competência fechada não podem ser criadas nem aprovadas, e o
-- fechamento exige que as férias pendentes do mês tenham sido decididas. Recusar ou
-- cancelar um pedido pendente continua permitido: não altera o espelho.
--
-- Concorrência: as duas guardas travam a linha do colaborador, a mesma que o fechamento
-- trava antes de conferir a revisão. Aprovação primeiro -> fechamento falha STALE_CLOSURE;
-- fechamento primeiro -> pedido/aprovação falha PERIOD_CLOSED.
--
-- SECURITY DEFINER: a decisão não pode depender do que o papel de quem escreve enxerga em
-- monthly_timesheets/vacation_requests. Execução direta revogada.

CREATE FUNCTION public.guard_vacation_closed_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.status IN ('PENDING', 'APPROVED'))
     OR (TG_OP = 'UPDATE' AND NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED') THEN
    PERFORM 1 FROM public.employees WHERE id = NEW.employee_id FOR UPDATE;
    IF EXISTS (
      SELECT 1
        FROM public.monthly_timesheets mt
       WHERE mt.employee_id = NEW.employee_id
         AND mt.period_start <= NEW.end_date
         AND mt.period_end >= NEW.start_date
    ) THEN
      RAISE EXCEPTION 'PERIOD_CLOSED: competência fechada' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_vacation_closed_period() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_vacation_requests_closed_period
  BEFORE INSERT OR UPDATE ON public.vacation_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_vacation_closed_period();

CREATE FUNCTION public.guard_closure_pending_vacations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.employees WHERE id = NEW.employee_id FOR UPDATE;
  IF EXISTS (
    SELECT 1
      FROM public.vacation_requests vr
     WHERE vr.employee_id = NEW.employee_id
       AND vr.status = 'PENDING'
       AND vr.start_date <= NEW.period_end
       AND vr.end_date >= NEW.period_start
  ) THEN
    RAISE EXCEPTION 'PENDING_VACATIONS_EXIST: decida as férias pendentes antes de fechar a competência'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_closure_pending_vacations() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_monthly_timesheets_pending_vacations
  BEFORE INSERT ON public.monthly_timesheets
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_closure_pending_vacations();

