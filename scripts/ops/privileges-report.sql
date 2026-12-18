-- Relatório de privilégios efetivos (somente leitura). A03-02.
-- Rodar no projeto Supabase de produção (SQL Editor ou psql) e comparar com as listas
-- declaradas em tests/integration/a03-02-privileges-catalog.test.ts. Cada seção vazia
-- indica conformidade; as seções 1, 2, 5 e 6 devem bater exatamente com o teste.

-- 1. Funções de public executáveis por anon (esperado: as 7 RPCs do totem e de saúde).
SELECT '1 anon executa' AS secao, p.proname AS item
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE')
UNION ALL
-- 2. Funções de public executáveis por authenticated, com indicação de SECURITY DEFINER.
SELECT '2 authenticated executa', p.proname || CASE WHEN p.prosecdef THEN ' (definer)' ELSE '' END
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
UNION ALL
-- 3. Funções executáveis por PUBLIC em public e nos schemas privados (esperado: nenhuma).
SELECT '3 PUBLIC executa', n.nspname || '.' || p.proname
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE (n.nspname = 'public' OR n.nspname LIKE 'np\_%')
   AND EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
UNION ALL
-- 4. SECURITY DEFINER sem search_path vazio (esperado: nenhuma).
SELECT '4 definer sem search_path', n.nspname || '.' || p.proname
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE (n.nspname = 'public' OR n.nspname LIKE 'np\_%') AND p.prosecdef
   AND NOT ('search_path=""' = ANY(COALESCE(p.proconfig, '{}')))
UNION ALL
-- 5. Privilégios de tabela de authenticated.
SELECT '5 authenticated tabela', table_name || ':' || string_agg(privilege_type, ',' ORDER BY privilege_type)
  FROM information_schema.role_table_grants
 WHERE grantee = 'authenticated' AND table_schema = 'public' GROUP BY table_name
UNION ALL
-- 6. Privilégios por coluna de authenticated sem o privilégio na tabela inteira.
SELECT '6 authenticated coluna', cp.table_name || '|' || cp.privilege_type || ':' || string_agg(cp.column_name, ',' ORDER BY cp.column_name)
  FROM information_schema.column_privileges cp
 WHERE cp.grantee = 'authenticated' AND cp.table_schema = 'public'
   AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants g
                    WHERE g.grantee = 'authenticated' AND g.table_schema = 'public'
                      AND g.table_name = cp.table_name AND g.privilege_type = cp.privilege_type)
 GROUP BY cp.table_name, cp.privilege_type
UNION ALL
-- 7. Qualquer privilégio de anon em tabelas ou colunas de public (esperado: nenhum).
SELECT '7 anon tabela/coluna', table_name || '.' || column_name || ':' || privilege_type
  FROM information_schema.column_privileges WHERE grantee = 'anon' AND table_schema = 'public'
UNION ALL
-- 8. Tabelas de public sem RLS ativada e forçada (esperado: nenhuma).
SELECT '8 sem RLS forçada', c.relname
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
UNION ALL
-- 9. USAGE dos papéis da API nos schemas privados (esperado: nenhum).
SELECT '9 USAGE privado', n.nspname || ':' || r
  FROM pg_namespace n, unnest(ARRAY['anon', 'authenticated', 'authenticator', 'public']) r
 WHERE n.nspname LIKE 'np\_%' AND has_schema_privilege(r, n.oid, 'USAGE')
UNION ALL
-- 10. Objetos de public e np_* que não pertencem a postgres (esperado: nenhum).
SELECT '10 proprietário', n.nspname || '.' || c.relname || ' → ' || pg_get_userbyid(c.relowner)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE (n.nspname = 'public' OR n.nspname LIKE 'np\_%') AND pg_get_userbyid(c.relowner) <> 'postgres'
UNION ALL
-- 11. Privilégios padrão do papel postgres em public (esperado: sem anon nem authenticated).
SELECT '11 padrão postgres', d.defaclobjtype::text || ':' || array_to_string(d.defaclacl, ',')
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
 WHERE pg_get_userbyid(d.defaclrole) = 'postgres' AND (n.nspname = 'public' OR d.defaclnamespace = 0)
UNION ALL
-- 12. Trava de sessão do PostgREST (A02-06) e GraphQL.
SELECT '12 authenticator', array_to_string(rolconfig, ' ; ') FROM pg_roles WHERE rolname = 'authenticator'
UNION ALL
SELECT '12 extensão', extname FROM pg_extension WHERE extname = 'pg_graphql'
ORDER BY 1, 2;
