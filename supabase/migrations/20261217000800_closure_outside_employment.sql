-- D5: o fechamento calcula os dias fora do contrato (antes da admissão ou depois do
-- desligamento) como NOT_EMPLOYED, sem jornada esperada nem falta. Batida em dia fora do
-- contrato recebe a flag PUNCH_OUTSIDE_EMPLOYMENT e exige decisão do RH (desconsiderar por
-- ajuste). A rota já recusa o fechamento; esta trava repete a regra no banco, junto com a
-- trava de competência posterior ao desligamento (A08-02).

CREATE OR REPLACE FUNCTION public.guard_closure_after_termination()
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

  IF jsonb_typeof(NEW.snapshot_json->'days') = 'array' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.snapshot_json->'days') d
     WHERE jsonb_typeof(d->'flags') = 'array' AND d->'flags' ? 'PUNCH_OUTSIDE_EMPLOYMENT'
  ) THEN
    RAISE EXCEPTION 'PUNCH_OUTSIDE_EMPLOYMENT: há batidas fora do período do contrato' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_closure_after_termination() FROM PUBLIC, anon, authenticated, service_role;
