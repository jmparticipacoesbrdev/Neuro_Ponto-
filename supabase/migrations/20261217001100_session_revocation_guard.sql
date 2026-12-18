-- A02-06 (D8): revogação da sessão vale na requisição seguinte também na API do Supabase.
--
-- O app já recusava na hora (getUser consulta o GoTrue). O PostgREST, porém, só confere a
-- assinatura e a validade do JWT: depois de bloquear, encerrar (saída global) ou excluir a
-- conta, o access token antigo continuava lendo e gravando até expirar (jwt_expiry, 1 h).
--
-- check_request_session roda como db_pre_request antes de toda chamada REST/RPC. Para o papel
-- authenticated exige que a sessão do JWT ainda exista (e não tenha passado de not_after) e
-- que o usuário exista, não esteja bloqueado nem excluído. anon (totem) e service_role
-- passam direto. PT401 vira HTTP 401 no PostgREST.

CREATE OR REPLACE FUNCTION public.check_request_session()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims jsonb;
  v_sub text;
  v_sid text;
  v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  v_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  IF v_claims IS NULL OR COALESCE(v_claims->>'role', '') <> 'authenticated' THEN
    RETURN;
  END IF;

  v_sub := COALESCE(v_claims->>'sub', '');
  v_sid := COALESCE(v_claims->>'session_id', '');

  IF v_sub !~ v_uuid OR v_sid !~ v_uuid OR NOT EXISTS (
    SELECT 1
      FROM auth.sessions s
      JOIN auth.users u ON u.id = s.user_id
     WHERE s.id = v_sid::uuid
       AND s.user_id = v_sub::uuid
       AND (s.not_after IS NULL OR s.not_after > now())
       AND u.deleted_at IS NULL
       AND (u.banned_until IS NULL OR u.banned_until <= now())
  ) THEN
    RAISE EXCEPTION 'SESSION_REVOKED: session is no longer valid'
      USING ERRCODE = 'PT401';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.check_request_session() FROM PUBLIC;
-- O PostgREST executa a função no papel da requisição: anon também precisa de EXECUTE.
GRANT EXECUTE ON FUNCTION public.check_request_session() TO anon, authenticated, service_role;

ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.check_request_session';
NOTIFY pgrst, 'reload config';
