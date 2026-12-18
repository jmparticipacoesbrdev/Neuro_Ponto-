-- A06-01: sobreaviso que toca uma competência fechada não pode ser criado, cancelado,
-- alterado ou excluído. Mesmo padrão de guard_adjustments_closed_period: trava a linha do
-- colaborador (o fechamento trava a mesma linha antes de conferir a revisão), então as duas
-- ordens concorrentes serializam: cancelamento primeiro -> fechamento falha STALE_CLOSURE;
-- fechamento primeiro -> cancelamento falha PERIOD_CLOSED.
--
-- "Toca" = o intervalo [starts_at, ends_at) cruza [period_start 00:00, period_end + 1 00:00)
-- no fuso gravado no espelho (snapshot_json.branchTimezone), o mesmo recorte de
-- monthlyOnCall no fechamento. Espelhos sem o campo usam o fuso atual da filial.
--
-- SECURITY DEFINER: a guarda não pode depender da visibilidade de monthly_timesheets para o
-- papel de quem escreve (manager pode alterar sobreaviso). Execução direta revogada.

CREATE FUNCTION public.guard_on_call_closed_period()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_employee_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.employee_id ELSE NEW.employee_id END;
  v_zone text;
BEGIN
  SELECT b.timezone INTO STRICT v_zone
    FROM public.employees e JOIN public.branches b ON b.id = e.branch_id
   WHERE e.id = v_employee_id
     FOR UPDATE OF e;

  IF EXISTS (
    SELECT 1
      FROM public.monthly_timesheets mt
      CROSS JOIN LATERAL (
        SELECT COALESCE(mt.snapshot_json->>'branchTimezone', v_zone) AS zone
      ) z
      CROSS JOIN LATERAL (
        SELECT mt.period_start::timestamp AT TIME ZONE z.zone AS lower_bound,
               (mt.period_end + 1)::timestamp AT TIME ZONE z.zone AS upper_bound
      ) p
     WHERE mt.employee_id = v_employee_id
       AND (
         (TG_OP <> 'DELETE' AND NEW.starts_at < p.upper_bound AND NEW.ends_at > p.lower_bound)
         OR (TG_OP <> 'INSERT' AND OLD.starts_at < p.upper_bound AND OLD.ends_at > p.lower_bound)
       )
  ) THEN
    RAISE EXCEPTION 'PERIOD_CLOSED: competência fechada' USING ERRCODE = '42501';
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_on_call_closed_period() FROM PUBLIC, anon, authenticated, service_role;

-- Nome ordenado antes de trg_on_call_shifts_validate: a trava do colaborador vem primeiro.
CREATE TRIGGER trg_on_call_shifts_closed_period
  BEFORE INSERT OR UPDATE OR DELETE ON public.on_call_shifts
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_on_call_closed_period();
