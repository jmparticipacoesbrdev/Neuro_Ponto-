-- A RPC de fechamento já bloqueia employees antes de consultar pendências.
-- Serializar as solicitações e revisões pela mesma linha.
CREATE OR REPLACE FUNCTION public.guard_adjustments_closed_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.employees WHERE id = NEW.employee_id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.monthly_timesheets mt
    WHERE mt.employee_id = NEW.employee_id
      AND NEW.shift_date BETWEEN mt.period_start AND mt.period_end
  ) THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: competência fechada' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.validate_closure_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  zone_name text;
  next_month date;
BEGIN
  SELECT b.timezone INTO STRICT zone_name
    FROM public.employees e JOIN public.branches b ON b.id = e.branch_id
    WHERE e.id = NEW.employee_id FOR UPDATE OF e;
  next_month := (date_trunc('month', NEW.period_start::timestamp) + interval '1 month')::date;
  IF NEW.reference_month IS DISTINCT FROM to_char(NEW.period_start, 'YYYY-MM')
     OR extract(day FROM NEW.period_start) <> 1 OR NEW.period_end <> next_month - 1 THEN
    RAISE EXCEPTION 'INVALID_PERIOD: competência e datas incompatíveis';
  END IF;
  -- Mesmo limite de MAX_SHIFT_WINDOW_MINUTES em pairing.ts.
  IF (statement_timestamp() AT TIME ZONE zone_name) < next_month + interval '16 hours' THEN
    RAISE EXCEPTION 'PERIOD_OPEN: aguarde o fim da janela de jornada';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.monthly_timesheets
    WHERE employee_id = NEW.employee_id AND reference_month > NEW.reference_month
  ) THEN
    RAISE EXCEPTION 'LATER_PERIOD_CLOSED: já existe uma competência posterior fechada';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_validate_closure_period
BEFORE INSERT ON public.monthly_timesheets
FOR EACH ROW EXECUTE FUNCTION public.validate_closure_period();
