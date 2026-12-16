-- Migration 0011 (Fase 3C): anti-replay do QR TOTP no Postgres.
-- Substitui o Map em memória do processo Next.js (não compartilhado entre instâncias
-- nem preservado em restarts). Cada código (contador TOTP) do totem pode ser resgatado
-- uma única vez por colaborador; retry com a mesma idempotency_key é aceito.

CREATE TABLE public.totem_totp_redemptions (
  totem_device_id uuid NOT NULL REFERENCES public.totem_devices(id),
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  totp_counter bigint NOT NULL CHECK (totp_counter >= 0),
  idempotency_key uuid NOT NULL,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (totem_device_id, employee_id, totp_counter)
);

-- FK employee_id + limpeza por idade
CREATE INDEX idx_totem_totp_redemptions_employee ON public.totem_totp_redemptions (employee_id);
CREATE INDEX idx_totem_totp_redemptions_redeemed_at ON public.totem_totp_redemptions (redeemed_at);

ALTER TABLE public.totem_totp_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.totem_totp_redemptions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.totem_totp_redemptions FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.totem_totp_redemptions IS
  'Resgates de código QR/TOTP por colaborador (anti-replay). Estado efêmero: linhas com mais de 10 min são descartadas.';

-- Prova: HMAC-SHA256('totem-totp-v1|<device>|<employee>|<counter>|<idempotency_key>', np_closure.signing_key)
CREATE OR REPLACE FUNCTION public.claim_totem_totp(
  p_totem_device_id uuid,
  p_employee_id uuid,
  p_totp_counter bigint,
  p_idempotency_key uuid,
  p_proof text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_expected text;
  v_existing_key uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF p_totp_counter IS NULL OR p_totp_counter < 0 THEN
    RAISE EXCEPTION 'INVALID_TOTP_COUNTER' USING ERRCODE = '22023';
  END IF;

  SELECT encode(
    extensions.hmac(
      convert_to(
        'totem-totp-v1|' || p_totem_device_id::text || '|' || p_employee_id::text || '|' ||
        p_totp_counter::text || '|' || p_idempotency_key::text,
        'UTF8'
      ),
      secret,
      'sha256'
    ),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_TOTEM_PROOF' USING ERRCODE = '42501';
  END IF;

  -- O resgate é sempre do próprio colaborador autenticado, na empresa do totem ativo
  PERFORM 1
    FROM public.employees e
    JOIN public.totem_devices d
      ON d.id = p_totem_device_id
     AND d.active = true
     AND d.company_id = e.company_id
     AND d.organization_id = e.organization_id
   WHERE e.id = p_employee_id
     AND e.active = true
     AND e.user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  -- Limpeza oportunista (janela TOTP máxima ±1 passo de 30s ≪ 10 min)
  DELETE FROM public.totem_totp_redemptions
   WHERE totem_device_id = p_totem_device_id
     AND redeemed_at < now() - interval '10 minutes';

  INSERT INTO public.totem_totp_redemptions (totem_device_id, employee_id, totp_counter, idempotency_key)
  VALUES (p_totem_device_id, p_employee_id, p_totp_counter, p_idempotency_key)
  ON CONFLICT (totem_device_id, employee_id, totp_counter) DO NOTHING;

  IF NOT FOUND THEN
    SELECT idempotency_key INTO v_existing_key
      FROM public.totem_totp_redemptions
     WHERE totem_device_id = p_totem_device_id
       AND employee_id = p_employee_id
       AND totp_counter = p_totp_counter;

    IF v_existing_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'TOTP_REPLAYED: code already redeemed by this employee' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('claimed', true, 'idempotent_replay', true);
  END IF;

  RETURN jsonb_build_object('claimed', true, 'idempotent_replay', false);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_totem_totp(uuid, uuid, bigint, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_totem_totp(uuid, uuid, bigint, uuid, text) TO authenticated;
