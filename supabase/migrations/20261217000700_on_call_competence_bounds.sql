-- A05-01 (sobreaviso): os limites de cada competência são instantes UTC gravados no espelho
-- (snapshot_json.onCall.fromUtc / untilUtc). O fechamento encadeia: o início de uma
-- competência é o fim gravado na anterior, então o fim de maio é exatamente o início de junho
-- mesmo que o fuso da filial mude entre os fechamentos. Antes, cada fechamento recortava pelo
-- fuso atual e uma hora de sobreaviso podia sumir ou ser contada duas vezes.
--
-- A trava de período fechado (5C) passa a usar os mesmos limites gravados. Espelhos antigos,
-- sem os campos, mantêm o recorte anterior pelo fuso do espelho (ou o atual da filial).

CREATE OR REPLACE FUNCTION public.guard_on_call_closed_period()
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
        SELECT COALESCE((mt.snapshot_json->'onCall'->>'fromUtc')::timestamptz,
                        mt.period_start::timestamp AT TIME ZONE z.zone) AS lower_bound,
               COALESCE((mt.snapshot_json->'onCall'->>'untilUtc')::timestamptz,
                        (mt.period_end + 1)::timestamp AT TIME ZONE z.zone) AS upper_bound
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
