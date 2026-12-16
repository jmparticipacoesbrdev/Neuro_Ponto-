-- Migration 0013 (Fase 4D): rate limit persistente no Postgres (válido entre instâncias).
--
-- Mesmo padrão do anti-replay TOTP (0011): a aplicação envia apenas subjects HMAC
-- (nunca IP, CPF ou chave do dispositivo em claro) e uma prova
-- HMAC-SHA256('rate-limit-v1|<bucket>|<subject>', np_closure.signing_key). Sem a prova,
-- ninguém consegue consumir a cota de terceiros chamando a RPC diretamente.
-- Os limites são definidos aqui (não vêm do cliente). Janela fixa; rejeições também
-- contam dentro da janela.

CREATE SCHEMA IF NOT EXISTS np_rate;
REVOKE ALL ON SCHEMA np_rate FROM PUBLIC, anon, authenticated;

CREATE TABLE np_rate.hits (
  bucket text NOT NULL,
  subject char(64) NOT NULL CHECK (subject ~ '^[a-f0-9]{64}$'),
  window_start timestamptz NOT NULL,
  hits integer NOT NULL CHECK (hits > 0),
  PRIMARY KEY (bucket, subject, window_start)
);

-- Limpeza incremental por bucket das janelas expiradas
CREATE INDEX idx_np_rate_hits_bucket_window ON np_rate.hits (bucket, window_start);

ALTER TABLE np_rate.hits ENABLE ROW LEVEL SECURITY;
ALTER TABLE np_rate.hits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON np_rate.hits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_bucket text,
  p_subject text,
  p_proof text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
  v_window_seconds integer;
  v_expected text;
  v_epoch double precision := extract(epoch FROM now());
  v_window_start timestamptz;
  v_hits integer;
BEGIN
  CASE p_bucket
    WHEN 'kiosk_punch:ip' THEN v_limit := 120; v_window_seconds := 60;
    WHEN 'kiosk_punch:device' THEN v_limit := 60; v_window_seconds := 60;
    -- 10 > limiar do bloqueio do banco (5 falhas): o lockout desbloqueável pelo RH atua
    -- primeiro e o desbloqueio vale na hora; este limite é o teto contra força bruta.
    WHEN 'kiosk_punch:cpf' THEN v_limit := 10; v_window_seconds := 900;
    WHEN 'invitation_claim:ip' THEN v_limit := 10; v_window_seconds := 900;
    WHEN 'invitation_claim:user' THEN v_limit := 5; v_window_seconds := 900;
    ELSE RAISE EXCEPTION 'UNKNOWN_BUCKET' USING ERRCODE = '22023';
  END CASE;

  IF p_subject IS NULL OR p_subject !~ '^[a-f0-9]{64}$'
     OR p_proof IS NULL OR p_proof !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  SELECT encode(
    extensions.hmac(
      convert_to('rate-limit-v1|' || p_bucket || '|' || p_subject, 'UTF8'),
      secret,
      'sha256'
    ),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_RATE_LIMIT_PROOF' USING ERRCODE = '42501';
  END IF;

  v_window_start := to_timestamp(floor(v_epoch / v_window_seconds) * v_window_seconds);

  INSERT INTO np_rate.hits AS h (bucket, subject, window_start, hits)
  VALUES (p_bucket, p_subject, v_window_start, 1)
  ON CONFLICT (bucket, subject, window_start)
  DO UPDATE SET hits = h.hits + 1
  RETURNING h.hits INTO v_hits;

  -- Limpeza incremental (limitada) das janelas expiradas do mesmo bucket
  DELETE FROM np_rate.hits
   WHERE ctid IN (
     SELECT ctid FROM np_rate.hits
      WHERE bucket = p_bucket
        AND window_start < v_window_start - make_interval(secs => v_window_seconds)
      LIMIT 100
   );

  RETURN jsonb_build_object(
    'allowed', v_hits <= v_limit,
    'limit', v_limit,
    'remaining', GREATEST(v_limit - v_hits, 0),
    'retry_after_seconds', CASE WHEN v_hits <= v_limit THEN 0
      ELSE GREATEST(1, ceil(extract(epoch FROM v_window_start) + v_window_seconds - v_epoch))::integer END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, text, text) TO anon, authenticated;
