-- A03-02: privilégios efetivos.
--
-- D9: os privilégios padrão do Supabase concedem ALL em tabelas, sequências e funções novas
--     de public a anon e authenticated. Cada migration fazia REVOKE; uma que esquecesse
--     publicava a tabela ou a RPC para a API. A partir daqui, objetos criados pelas
--     migrations (papel postgres) nascem fechados e precisam de GRANT explícito.
--     Os padrões do supabase_admin não pertencem ao projeto e ficam como estão.
-- D10: funções de trigger e auxiliares puras estavam executáveis por PUBLIC e anon.
--     Gatilhos não dependem de EXECUTE ao disparar (só ao criar o trigger).
--
-- Conferência: tests/integration/a03-02-privileges-catalog.test.ts e
-- scripts/ops/privileges-report.sql.

-- D9 ---------------------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
-- PUBLIC recebe EXECUTE em toda função nova, em qualquer schema, por padrão do PostgreSQL.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- D10: funções de trigger -----------------------------------------------------------------
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prorettype = 'trigger'::regtype
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END;
$$;

-- D10: auxiliares puras. authenticated mantém: CHECK de CPF/CNPJ e gatilhos de quem grava
-- (geocerca) avaliam essas funções no papel da requisição. O totem (anon) usa só RPCs
-- SECURITY DEFINER, que executam como postgres.
REVOKE ALL ON FUNCTION public.compute_punch_integrity_hash(uuid, uuid, bigint, uuid, text, timestamptz, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.compute_timesheet_signature_hash(text, uuid, timestamptz, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.haversine_distance_meters(double precision, double precision, double precision, double precision) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_valid_cnpj(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_valid_cpf(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compute_punch_integrity_hash(uuid, uuid, bigint, uuid, text, timestamptz, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.compute_timesheet_signature_hash(text, uuid, timestamptz, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.haversine_distance_meters(double precision, double precision, double precision, double precision) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_valid_cnpj(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_valid_cpf(text) TO authenticated, service_role;

-- Defesa em profundidade: os schemas privados já não têm USAGE para a API.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA np_audit, np_closure, np_fiscal, np_lgpd, np_rate FROM PUBLIC;
