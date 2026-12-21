import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// A03-02: catálogo de privilégios efetivos comparado com a lista declarada. Qualquer
// privilégio novo (tabela, coluna, função, padrão) precisa ser declarado aqui de propósito.
// scripts/ops/privileges-report.sql roda as mesmas consultas no projeto de produção.
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const PRIVATE = ['np_audit', 'np_closure', 'np_fiscal', 'np_lgpd', 'np_rate', 'np_restore'];
const API_ROLES = ['anon', 'authenticated'];

// Totem público: chamadas sem sessão, todas SECURITY DEFINER com prova HMAC do servidor.
const ANON_FUNCTIONS = [
  'check_request_session', 'consume_rate_limit', 'health_ping', 'register_kiosk_credential_failure',
  'register_totem_punch', 'resolve_kiosk_employee_credentials', 'resolve_totem_device_for_server',
];

// Funções executáveis por authenticated: [nome, SECURITY DEFINER].
const AUTHENTICATED_FUNCTIONS: [string, boolean][] = [
  ['acknowledge_notice', true], ['archive_notice', true], ['audit_fiscal_export', true],
  ['cancel_punch_adjustment', true], ['cancel_vacation_request', true], ['check_request_session', true],
  ['claim_employee_invitation', true], ['claim_totem_totp', true], ['close_monthly_timesheet', true],
  ['closure_revision', true], ['compute_punch_integrity_hash', false], ['compute_timesheet_signature_hash', false],
  ['consume_rate_limit', true], ['create_employee_invitation', true], ['create_notice', true],
  ['create_totem_device', true], ['enroll_biometric_template', true], ['fiscal_revision', true],
  ['get_punch_time_zones', true], ['grant_biometric_consent', true], ['has_org_role', true],
  ['haversine_distance_meters', false], ['health_ping', false], ['is_org_member', true],
  // Avaliadas no papel de quem grava: trigger de sobreaviso e CHECK de CPF/CNPJ.
  ['is_rest_or_holiday_for_employee', false], ['is_valid_cnpj', false], ['is_valid_cpf', false],
  ['list_kiosk_lockouts', true], ['list_security_audit_events', true], ['log_payroll_export', true],
  ['log_rejected_punch_attempt', true], ['register_kiosk_credential_failure', true], ['register_punch', true],
  ['register_totem_punch', true], ['release_kiosk_lockout', true], ['request_punch_adjustment', true],
  ['request_vacation', true], ['resolve_kiosk_employee_credentials', true], ['resolve_totem_by_id_for_server', true],
  ['resolve_totem_device_for_server', true], ['review_punch_adjustment', true], ['review_vacation_request', true],
  ['revoke_biometric_consent', true], ['revoke_totem_device', true], ['set_employee_totem_pin', true],
  ['sign_monthly_timesheet', true],
];

// Privilégios de tabela de authenticated (a RLS decide as linhas; ver docs/matriz-autorizacao.md).
const AUTHENTICATED_TABLES: Record<string, string> = {
  biometric_consents: 'SELECT', branch_networks: 'DELETE,INSERT,SELECT', branches: 'INSERT,SELECT', companies: 'INSERT,SELECT',
  employee_invitations: 'SELECT', employees: 'INSERT,SELECT', fiscal_export_logs: 'SELECT',
  holidays: 'DELETE,INSERT,SELECT', monthly_timesheets: 'SELECT', notice_acknowledgments: 'SELECT',
  notices: 'SELECT', on_call_shifts: 'INSERT,SELECT', organization_members: 'INSERT,SELECT',
  organizations: 'SELECT', punch_adjustments: 'SELECT', punch_rejected_attempts: 'SELECT',
  rep_fiscal_records: 'SELECT', rep_registrations: 'SELECT', security_audit_events: 'SELECT',
  time_bank_entries: 'SELECT', time_punches: 'SELECT', vacation_requests: 'SELECT', work_schedules: 'INSERT,SELECT',
};

// Privilégios por coluna onde não há o privilégio na tabela inteira.
const AUTHENTICATED_COLUMNS: Record<string, string> = {
  'branches|UPDATE': 'active,geofence_mode,geofence_radius_meters,latitude,longitude,name,punch_verification_methods,timezone',
  'companies|UPDATE': 'active,legal_name,time_bank_policy,trade_name',
  'employees|UPDATE': 'active,branch_id,esocial_registration,full_name,geofence_mode_override,punch_verification_methods_override,terminated_at,work_schedule_id',
  'holidays|UPDATE': 'branch_id,holiday_date,name',
  'on_call_shifts|UPDATE': 'status',
  'organization_members|UPDATE': 'active,role',
  'organizations|UPDATE': 'active,name,slug',
  'totem_devices|SELECT': 'active,branch_id,company_id,created_at,created_by_user_id,id,last_seen_at,name,organization_id,totp_step_seconds',
  'work_schedules|UPDATE': 'active,break_minutes,config,daily_expected_minutes,entry_time,exit_time,name,schedule_type,tolerance_daily_minutes,tolerance_per_punch_minutes',
};

// Segredos: nenhum papel da API lê, em nenhuma coluna.
const SECRET_COLUMNS: [string, string][] = [
  ['totem_devices', 'device_key_hash'], ['totem_devices', 'totp_secret_encrypted'],
  ['employee_biometric_templates', '*'], ['employee_totem_pins', '*'], ['company_nsr_counters', '*'],
  ['kiosk_credential_lockouts', '*'], ['totem_totp_redemptions', '*'], ['kiosk_unlock_events', '*'],
];

describe('A03-02 Integration — catálogo de privilégios efetivos', () => {
  let db: pg.Client;
  const rows = async <T>(sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as T[];

  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
  });
  afterAll(async () => {
    await db?.end();
  });

  it('anon executa só as RPCs do totem público e de saúde', async () => {
    const found = await rows<{ proname: string }>(`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE') ORDER BY 1`);
    expect(found.map((r) => r.proname)).toEqual([...ANON_FUNCTIONS].sort());
  });

  it('authenticated executa exatamente a lista declarada; nenhuma função de trigger', async () => {
    const found = await rows<{ proname: string; prosecdef: boolean }>(`
      SELECT p.proname, p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND has_function_privilege('authenticated', p.oid, 'EXECUTE') ORDER BY 1`);
    expect(found.map((r) => [r.proname, r.prosecdef])).toEqual([...AUTHENTICATED_FUNCTIONS].sort((a, b) => a[0].localeCompare(b[0])));
  });

  it('PUBLIC não executa nenhuma função de public nem dos schemas privados', async () => {
    const found = await rows<{ fn: string }>(`
      SELECT n.nspname || '.' || p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = ANY($1) AND EXISTS (
         SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
          WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
       ORDER BY 1`, [['public', ...PRIVATE]]);
    expect(found.map((r) => r.fn)).toEqual([]);
  });

  it('toda função SECURITY DEFINER fixa search_path vazio', async () => {
    const found = await rows<{ fn: string }>(`
      SELECT n.nspname || '.' || p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = ANY($1) AND p.prosecdef
         AND NOT ('search_path=""' = ANY(COALESCE(p.proconfig, '{}'))) ORDER BY 1`, [['public', ...PRIVATE]]);
    expect(found.map((r) => r.fn)).toEqual([]);
  });

  it('anon não tem privilégio em nenhuma tabela, coluna ou sequência de public', async () => {
    const tables = await rows<{ t: string }>(`
      SELECT table_name || ':' || privilege_type AS t FROM information_schema.role_table_grants
       WHERE grantee = 'anon' AND table_schema = 'public'
      UNION
      SELECT table_name || '.' || column_name || ':' || privilege_type FROM information_schema.column_privileges
       WHERE grantee = 'anon' AND table_schema = 'public'
      UNION
      SELECT c.relname || ':USAGE' FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'S'
         AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('anon', c.oid, 'USAGE') ELSE false END`);
    expect(tables.map((r) => r.t)).toEqual([]);
  });

  it('authenticated tem exatamente os privilégios de tabela e de coluna declarados', async () => {
    const tables = await rows<{ table_name: string; privs: string }>(`
      SELECT table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privs
        FROM information_schema.role_table_grants
       WHERE grantee = 'authenticated' AND table_schema = 'public' GROUP BY 1 ORDER BY 1`);
    expect(Object.fromEntries(tables.map((r) => [r.table_name, r.privs]))).toEqual(AUTHENTICATED_TABLES);

    const columns = await rows<{ k: string; cols: string }>(`
      SELECT cp.table_name || '|' || cp.privilege_type AS k, string_agg(cp.column_name, ',' ORDER BY cp.column_name) AS cols
        FROM information_schema.column_privileges cp
       WHERE cp.grantee = 'authenticated' AND cp.table_schema = 'public'
         AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants g
                          WHERE g.grantee = 'authenticated' AND g.table_schema = 'public'
                            AND g.table_name = cp.table_name AND g.privilege_type = cp.privilege_type)
       GROUP BY 1 ORDER BY 1`);
    expect(Object.fromEntries(columns.map((r) => [r.k, r.cols]))).toEqual(AUTHENTICATED_COLUMNS);
  });

  it('colunas de segredo nunca são legíveis pelos papéis da API', async () => {
    const leaks: string[] = [];
    for (const role of API_ROLES) {
      for (const [table, column] of SECRET_COLUMNS) {
        const cols = column === '*'
          ? (await rows<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table])).map((r) => r.column_name)
          : [column];
        for (const c of cols) {
          const [res] = await rows<{ ok: boolean }>(`SELECT has_column_privilege($1, $2, $3, 'SELECT') AS ok`, [role, `public.${table}`, c]);
          if (res?.ok) leaks.push(`${role} → ${table}.${c}`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it('RLS ativada e forçada em toda tabela de public', async () => {
    const found = await rows<{ relname: string }>(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`);
    expect(found.map((r) => r.relname)).toEqual([]);
  });

  it('schemas privados sem USAGE para a API; nenhum objeto pertence a papéis da API', async () => {
    const usage = await rows<{ x: string }>(`
      SELECT n.nspname || ':' || r AS x FROM pg_namespace n, unnest(ARRAY['anon', 'authenticated', 'authenticator', 'public']) r
       WHERE n.nspname = ANY($1) AND has_schema_privilege(r, n.oid, 'USAGE')`, [PRIVATE]);
    expect(usage.map((r) => r.x)).toEqual([]);

    const owned = await rows<{ x: string }>(`
      SELECT n.nspname || '.' || c.relname AS x FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = ANY($1) AND pg_get_userbyid(c.relowner) <> 'postgres'
      UNION
      SELECT n.nspname || '.' || p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = ANY($1) AND pg_get_userbyid(p.proowner) <> 'postgres'`, [['public', ...PRIVATE]]);
    expect(owned.map((r) => r.x)).toEqual([]);
  });

  it('objetos novos criados pelas migrations (postgres) não nascem abertos à API', async () => {
    await db.query('BEGIN');
    try {
      await db.query('CREATE TABLE public.a0302_probe (id int)');
      await db.query('CREATE SEQUENCE public.a0302_probe_seq');
      await db.query('CREATE FUNCTION public.a0302_probe_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
      const [r] = await rows<Record<string, boolean>>(`
        SELECT has_table_privilege('anon', 'public.a0302_probe', 'SELECT') AS anon_table,
               has_table_privilege('authenticated', 'public.a0302_probe', 'SELECT,INSERT,UPDATE,DELETE') AS auth_table,
               has_sequence_privilege('anon', 'public.a0302_probe_seq', 'USAGE') AS anon_seq,
               has_sequence_privilege('authenticated', 'public.a0302_probe_seq', 'USAGE') AS auth_seq,
               has_function_privilege('anon', 'public.a0302_probe_fn()', 'EXECUTE') AS anon_fn,
               has_function_privilege('authenticated', 'public.a0302_probe_fn()', 'EXECUTE') AS auth_fn`);
      expect(r).toEqual({ anon_table: false, auth_table: false, anon_seq: false, auth_seq: false, anon_fn: false, auth_fn: false });
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
