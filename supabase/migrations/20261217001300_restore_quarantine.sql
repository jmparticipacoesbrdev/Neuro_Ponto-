-- A10-02/A07-01: restauração não reabre acessos revogados depois do backup.
--
-- Um backup devolve o estado de acesso da data em que foi feito: vínculos desligados, membros
-- suspensos, usuários bloqueados, totens revogados, consentimentos revogados, convites
-- cancelados, PINs e senhas trocados voltariam a valer. Por isso:
--
-- 1. Quarentena: a API (anon e authenticated) só funciona num banco LIBERADO. A liberação é
--    presa à instância (system_identifier do cluster + oid do banco): um dump restaurado em
--    outro banco ou cluster nasce em quarentena mesmo que traga a tabela de liberação, e o
--    backup-verify nem exporta os dados dela. service_role (scripts de operação) passa.
-- 2. Reconciliação: scripts/ops/restore-reconcile.mjs aplica o último retrato assinado do
--    registro de acessos (scripts/ops/access-ledger.mjs, guardado fora do banco) numa única
--    transação, confere o resultado e só então libera.
--
-- Limite: restauração física no MESMO cluster (PITR) preserva a instância; antes de abrir o
-- tráfego rode restore-reconcile --quarantine (runbook, seção 1). Instalação nova: liberar com
-- restore-reconcile --initial-release (só com o banco sem organizações).

CREATE SCHEMA IF NOT EXISTS np_restore;
REVOKE ALL ON SCHEMA np_restore FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE np_restore.release (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  system_identifier bigint,
  database_oid oid NOT NULL,
  released_at timestamptz NOT NULL DEFAULT now(),
  released_by text NOT NULL DEFAULT current_user,
  evidence jsonb NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT release_evidence_object CHECK (jsonb_typeof(evidence) = 'object'),
  CONSTRAINT release_revoked_after CHECK (revoked_at IS NULL OR revoked_at >= released_at)
);
-- Consulta de toda requisição da API: liberação vigente desta instância.
CREATE INDEX release_active_binding_idx ON np_restore.release (database_oid, system_identifier)
  WHERE revoked_at IS NULL;
ALTER TABLE np_restore.release ENABLE ROW LEVEL SECURITY;
ALTER TABLE np_restore.release FORCE ROW LEVEL SECURITY;
REVOKE ALL ON np_restore.release FROM PUBLIC, anon, authenticated, service_role;

-- Liberação é trilha: nunca apagada; a única alteração é marcar revoked_at uma vez.
CREATE FUNCTION np_restore.guard_release()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
     AND (to_jsonb(NEW) - 'revoked_at') = (to_jsonb(OLD) - 'revoked_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'np_restore.release is append-only (only revoked_at may be set once)'
    USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION np_restore.guard_release() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_release_append_only
  BEFORE UPDATE OR DELETE ON np_restore.release
  FOR EACH ROW EXECUTE FUNCTION np_restore.guard_release();
CREATE TRIGGER trg_release_no_truncate
  BEFORE TRUNCATE ON np_restore.release
  FOR EACH STATEMENT EXECUTE FUNCTION np_restore.guard_release();

-- Identidade da instância. pg_control_system() muda com o cluster (initdb), não com failover
-- nem com PITR; o oid muda a cada CREATE DATABASE. Sem permissão de leitura do controle,
-- a liberação fica presa só ao oid.
CREATE FUNCTION np_restore.current_binding(OUT system_identifier bigint, OUT database_oid oid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  SELECT d.oid INTO database_oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database();
  IF pg_catalog.has_function_privilege('pg_catalog.pg_control_system()', 'EXECUTE') THEN
    SELECT c.system_identifier INTO system_identifier FROM pg_catalog.pg_control_system() c;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION np_restore.current_binding() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION np_restore.is_released()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM np_restore.release r, np_restore.current_binding() b
     WHERE r.revoked_at IS NULL
       AND r.database_oid = b.database_oid
       AND r.system_identifier IS NOT DISTINCT FROM b.system_identifier
  );
$$;
REVOKE ALL ON FUNCTION np_restore.is_released() FROM PUBLIC, anon, authenticated, service_role;

-- Libera esta instância. Executável só pelo dono (postgres): restore-reconcile e a instalação.
CREATE FUNCTION np_restore.release(p_evidence jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id bigint;
BEGIN
  IF np_restore.is_released() THEN
    RAISE EXCEPTION 'ALREADY_RELEASED: esta instância já está liberada' USING ERRCODE = '55000';
  END IF;
  INSERT INTO np_restore.release (system_identifier, database_oid, evidence)
  SELECT b.system_identifier, b.database_oid, p_evidence FROM np_restore.current_binding() b
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION np_restore.release(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Coloca a instância em quarentena (PITR ou incidente). Devolve quantas liberações revogou.
CREATE FUNCTION np_restore.quarantine()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE np_restore.release SET revoked_at = now() WHERE revoked_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION np_restore.quarantine() FROM PUBLIC, anon, authenticated, service_role;

-- Aplica o retrato de acessos (fonte da verdade) ao banco restaurado.
--   p_state: retrato do access-ledger (listas por id; ver scripts/ops/lib/access-state.mjs).
--   p_stale: ids cujas credenciais restauradas não batem com a impressão do retrato
--            {pins: [employee_id], templates: [id], passwords: [user_id], emails: [user_id]}.
-- Nunca recria o que o backup não tem; credencial desatualizada é invalidada, não reposta.
CREATE FUNCTION np_restore.apply_access_snapshot(p_state jsonb, p_stale jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reason constant text := 'REVOGACAO_RECONCILIADA';
  v jsonb := '{}'::jsonb;
  n integer;
BEGIN
  IF jsonb_typeof(p_state) IS DISTINCT FROM 'object' OR jsonb_typeof(p_stale) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_INPUT: retrato inválido' USING ERRCODE = '22023';
  END IF;

  DROP TABLE IF EXISTS pg_temp.np_snap_orgs, pg_temp.np_snap_members, pg_temp.np_snap_employees,
    pg_temp.np_snap_users, pg_temp.np_snap_totems;
  CREATE TEMP TABLE pg_temp.np_snap_orgs ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'organizations', '[]')) AS s(id uuid, active boolean);
  CREATE TEMP TABLE pg_temp.np_snap_members ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'members', '[]')) AS s(id uuid, role text, active boolean);
  CREATE TEMP TABLE pg_temp.np_snap_employees ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'employees', '[]')) AS s(id uuid, active boolean, user_id uuid);
  CREATE TEMP TABLE pg_temp.np_snap_users ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'users', '[]')) AS s(id uuid, banned_until timestamptz, deleted boolean);
  CREATE TEMP TABLE pg_temp.np_snap_totems ON COMMIT DROP AS
    SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'totems', '[]')) AS s(id uuid, active boolean);

  -- Organizações e membros: o retrato manda; ausentes do retrato ficam inativos.
  UPDATE public.organizations o SET active = COALESCE(s.active, false)
    FROM public.organizations o2 LEFT JOIN pg_temp.np_snap_orgs s ON s.id = o2.id
   WHERE o.id = o2.id AND o.active IS DISTINCT FROM COALESCE(s.active, false);
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('organizations', n);

  UPDATE public.organization_members m
     SET active = COALESCE(s.active, false), role = COALESCE(s.role, m.role)
    FROM public.organization_members m2 LEFT JOIN pg_temp.np_snap_members s ON s.id = m2.id
   WHERE m.id = m2.id
     AND (m.active IS DISTINCT FROM COALESCE(s.active, false) OR m.role IS DISTINCT FROM COALESCE(s.role, m.role));
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('members', n);

  -- Usuários: bloqueio do retrato; ausentes ou excluídos ficam bloqueados por tempo indeterminado.
  UPDATE auth.users u
     SET banned_until = CASE WHEN s.id IS NULL OR s.deleted THEN 'infinity'::timestamptz ELSE s.banned_until END
    FROM auth.users u2 LEFT JOIN pg_temp.np_snap_users s ON s.id = u2.id
   WHERE u.id = u2.id
     AND u.banned_until IS DISTINCT FROM
         CASE WHEN s.id IS NULL OR s.deleted THEN 'infinity'::timestamptz ELSE s.banned_until END;
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('users', n);

  -- Vínculos: desliga primeiro (o trigger do 5A apaga PIN e templates e revoga consentimentos),
  -- corrige a conta vinculada e só depois reativa (sem credenciais).
  UPDATE public.employees e SET active = false
    FROM public.employees e2 LEFT JOIN pg_temp.np_snap_employees s ON s.id = e2.id
   WHERE e.id = e2.id AND e.active AND NOT COALESCE(s.active, false);
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('employees_inactivated', n);

  UPDATE public.employees e SET user_id = NULL
    FROM pg_temp.np_snap_employees s
   WHERE s.id = e.id AND e.user_id IS NOT NULL AND e.user_id IS DISTINCT FROM s.user_id;
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('employee_links_cleared', n);

  UPDATE public.employees e SET user_id = s.user_id
    FROM pg_temp.np_snap_employees s
   WHERE s.id = e.id AND e.user_id IS NULL AND s.user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = s.user_id);
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('employee_links_set', n);

  UPDATE public.employees e SET active = true
    FROM pg_temp.np_snap_employees s
   WHERE s.id = e.id AND NOT e.active AND s.active;
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('employees_reactivated', n);

  -- Totens: só desativa (revogação é definitiva).
  UPDATE public.totem_devices t SET active = false
    FROM public.totem_devices t2 LEFT JOIN pg_temp.np_snap_totems s ON s.id = t2.id
   WHERE t.id = t2.id AND t.active AND NOT COALESCE(s.active, false);
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('totems_revoked', n);

  -- Consentimentos concedidos que o retrato não tem: apaga os templates e revoga.
  DELETE FROM public.employee_biometric_templates bt
   USING public.biometric_consents c
   WHERE bt.consent_id = c.id AND c.status = 'GRANTED'
     AND NOT (c.id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_state->'consents', '[]'))));
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('templates_of_revoked_consents', n);

  UPDATE public.biometric_consents c
     SET status = 'REVOKED', revoked_at = now(), revoked_by_user_id = NULL, revocation_reason = v_reason
   WHERE c.status = 'GRANTED'
     AND NOT (c.id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_state->'consents', '[]'))));
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('consents_revoked', n);

  -- Convites ainda abertos no backup mas não no retrato.
  UPDATE public.employee_invitations i SET revoked_at = now()
   WHERE i.revoked_at IS NULL AND i.claimed_at IS NULL
     AND NOT (i.id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_state->'invitations', '[]'))));
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('invitations_revoked', n);

  -- Credenciais trocadas ou removidas depois do backup: invalidadas.
  DELETE FROM public.employee_totem_pins p
   WHERE p.employee_id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_stale->'pins', '[]')));
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('stale_pins', n);

  DELETE FROM public.employee_biometric_templates bt
   WHERE bt.id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_stale->'templates', '[]')));
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('stale_templates', n);

  -- Senha diferente da do retrato: anulada (o usuário redefine pela recuperação).
  UPDATE auth.users u SET encrypted_password = ''
   WHERE u.id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_stale->'passwords', '[]')))
     AND COALESCE(u.encrypted_password, '') <> '';
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('stale_passwords', n);

  -- E-mail diferente: a recuperação iria para o endereço antigo; bloqueia para tratamento manual.
  UPDATE auth.users u SET banned_until = 'infinity'
   WHERE u.id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_stale->'emails', '[]')))
     AND u.banned_until IS DISTINCT FROM 'infinity'::timestamptz;
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('stale_emails', n);

  -- Toda sessão e todo token emitidos antes do backup deixam de valer.
  DELETE FROM auth.refresh_tokens;
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('refresh_tokens', n);
  DELETE FROM auth.sessions;
  GET DIAGNOSTICS n = ROW_COUNT; v := v || jsonb_build_object('sessions', n);
  DELETE FROM auth.one_time_tokens;
  DELETE FROM auth.flow_state;

  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION np_restore.apply_access_snapshot(jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Confere o banco contra o retrato. Devolve a lista de divergências (vazia = conforme).
CREATE FUNCTION np_restore.verify_access_snapshot(p_state jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH
  so AS (SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'organizations', '[]')) AS s(id uuid, active boolean)),
  sm AS (SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'members', '[]')) AS s(id uuid, role text, active boolean)),
  se AS (SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'employees', '[]')) AS s(id uuid, active boolean, user_id uuid)),
  su AS (SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'users', '[]')) AS s(id uuid, banned_until timestamptz, deleted boolean)),
  st AS (SELECT * FROM jsonb_to_recordset(COALESCE(p_state->'totems', '[]')) AS s(id uuid, active boolean)),
  sc AS (SELECT jsonb_array_elements_text(COALESCE(p_state->'consents', '[]'))::uuid AS id),
  si AS (SELECT jsonb_array_elements_text(COALESCE(p_state->'invitations', '[]'))::uuid AS id),
  issues AS (
    SELECT 'organization:' || o.id AS k FROM public.organizations o LEFT JOIN so s ON s.id = o.id
     WHERE o.active IS DISTINCT FROM COALESCE(s.active, false)
    UNION ALL
    SELECT 'member:' || m.id FROM public.organization_members m LEFT JOIN sm s ON s.id = m.id
     WHERE m.active IS DISTINCT FROM COALESCE(s.active, false) OR (s.id IS NOT NULL AND m.role IS DISTINCT FROM s.role)
    UNION ALL
    SELECT 'employee:' || e.id FROM public.employees e LEFT JOIN se s ON s.id = e.id
     WHERE (e.active AND NOT COALESCE(s.active, false))
        OR (e.user_id IS NOT NULL AND e.user_id IS DISTINCT FROM s.user_id)
    UNION ALL
    SELECT 'user:' || u.id FROM auth.users u LEFT JOIN su s ON s.id = u.id
     WHERE u.banned_until IS DISTINCT FROM
           CASE WHEN s.id IS NULL OR s.deleted THEN 'infinity'::timestamptz ELSE s.banned_until END
       AND u.banned_until IS DISTINCT FROM 'infinity'::timestamptz
    UNION ALL
    SELECT 'totem:' || t.id FROM public.totem_devices t LEFT JOIN st s ON s.id = t.id
     WHERE t.active AND NOT COALESCE(s.active, false)
    UNION ALL
    SELECT 'consent:' || c.id FROM public.biometric_consents c
     WHERE c.status = 'GRANTED' AND c.id NOT IN (SELECT id FROM sc)
    UNION ALL
    SELECT 'template:' || bt.id FROM public.employee_biometric_templates bt
      JOIN public.biometric_consents c ON c.id = bt.consent_id
     WHERE c.status <> 'GRANTED'
    UNION ALL
    SELECT 'pin:' || p.employee_id FROM public.employee_totem_pins p
      JOIN public.employees e ON e.id = p.employee_id
     WHERE NOT e.active
    UNION ALL
    SELECT 'invitation:' || i.id FROM public.employee_invitations i
     WHERE i.revoked_at IS NULL AND i.claimed_at IS NULL AND i.id NOT IN (SELECT id FROM si)
    UNION ALL
    SELECT 'sessions' WHERE EXISTS (SELECT 1 FROM auth.sessions) OR EXISTS (SELECT 1 FROM auth.refresh_tokens)
  )
  SELECT COALESCE(jsonb_agg(k ORDER BY k), '[]'::jsonb) FROM issues;
$$;
REVOKE ALL ON FUNCTION np_restore.verify_access_snapshot(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Quarentena na API: db_pre_request do PostgREST (A02-06) recusa antes de qualquer chamada.
CREATE OR REPLACE FUNCTION public.check_request_session()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claims jsonb;
  v_role text;
  v_sub text;
  v_sid text;
  v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  v_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  v_role := COALESCE(v_claims->>'role', 'anon');

  -- A10-02: banco restaurado (ou em incidente) sem liberação não atende a API.
  IF v_role <> 'service_role' AND NOT np_restore.is_released() THEN
    RAISE EXCEPTION 'RESTORE_QUARANTINE: database restored and not yet reconciled'
      USING ERRCODE = 'PT503';
  END IF;

  IF v_role <> 'authenticated' THEN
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
GRANT EXECUTE ON FUNCTION public.check_request_session() TO anon, authenticated, service_role;

-- Atualização da produção viva (já há organizações): a instância continua liberada.
-- Banco vazio (instalação nova, db reset, CI ou projeto novo que vai receber uma restauração
-- só de dados) nasce em quarentena: a restauração é reconciliada pelo restore-reconcile e a
-- instalação nova é liberada por restore-reconcile --initial-release, que recusa se houver
-- organizações. Uma restauração nunca reexecuta esta migration (já consta no backup).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.organizations) THEN
    PERFORM np_restore.release(jsonb_build_object('kind', 'MIGRATION_UPGRADE', 'migration', '20261217001300'));
  END IF;
END;
$$;

NOTIFY pgrst, 'reload config';
