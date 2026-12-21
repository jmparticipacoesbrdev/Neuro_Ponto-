import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

// A03-01: matriz de autorização comprovada com sessões reais (Auth + PostgREST), por recurso e
// papel, numa organização com duas empresas e filiais distintas, e contra uma segunda organização.
// A tabela EXPECTED é a referência: docs/matriz-autorizacao.md reproduz o mesmo conteúdo.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

const ROLES = ['owner', 'admin', 'hr', 'manager', 'empA', 'empB', 'duo', 'susp', 'desl', 'ownerY'] as const;
type Role = (typeof ROLES)[number];
type Authed = { userId: string; client: SupabaseClient };
type Rows = Record<string, unknown>[];

function cpfFrom(seed: number): string {
  const digits = Array.from(String(100_000_000 + (seed % 899_999_999)).padStart(9, '0'), Number);
  for (const len of [9, 10]) {
    const sum = digits.slice(0, len).reduce((acc, d, i) => acc + d * (len + 1 - i), 0);
    const r = (sum * 10) % 11;
    digits.push(r === 10 ? 0 : r);
  }
  return digits.join('');
}

function cnpjFrom(seed: number): string {
  const digits = Array.from(`${String(10_000_000 + (seed % 89_999_999)).padStart(8, '0')}0001`, Number);
  for (const weights of [
    [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  ]) {
    const r = digits.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    digits.push(r < 2 ? 0 : 11 - r);
  }
  return digits.join('');
}

async function single<T>(promise: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await promise;
  if (error || !data) throw new Error(error?.message ?? 'resultado vazio');
  return data as T;
}

const P = ['owner', 'admin', 'hr', 'manager'] as const;
const ADMIN_HR = ['owner', 'admin', 'hr'] as const;

describe('A03-01 Integration — matriz de papéis por recurso', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 1_800_000;
  let seq = 0;
  const u = {} as Record<Role, Authed>;
  const org = { X: '', Y: '' };
  const company = { A: '', B: '', Y: '' };
  const branch = { A1: '', B1: '', Y1: '' };
  const schedule = { X: '', Y: '' };
  // Rótulos legíveis para os identificadores criados no cenário.
  const label = new Map<string, string>();
  const emp: Record<string, string> = {};
  const notice: Record<string, string> = {};
  const holiday: Record<string, string> = {};

  async function signIn(email: string): Promise<Authed> {
    const password = 'TestPass123!';
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
    const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
    const { error: signErr } = await client.auth.signInWithPassword({ email, password });
    if (signErr) throw new Error(signErr.message);
    return { userId: data.user.id, client };
  }

  async function newEmployee(key: string, orgKey: 'X' | 'Y', comp: string, br: string, sched: string, userId: string | null) {
    const row = await single<{ id: string }>(admin.from('employees').insert({
      organization_id: org[orgKey], company_id: comp, branch_id: br, work_schedule_id: sched,
      full_name: `Colaborador ${key} A0301`, cpf: cpfFrom(seed + ++seq), admission_date: '2025-01-02', user_id: userId,
    }).select('id').single());
    emp[key] = row.id;
    label.set(row.id, key);
  }

  async function punchFor(key: string, comp: string, orgKey: 'X' | 'Y', br: string) {
    const { data: counter } = await admin.from('company_nsr_counters').select('last_nsr').eq('company_id', comp).single();
    const nsr = Number(counter!.last_nsr) + 1;
    await single(admin.from('time_punches').insert({
      organization_id: org[orgKey], company_id: comp, employee_id: emp[key], branch_id: br, nsr,
      punched_at: '2026-03-10T12:00:00Z', idempotency_key: randomUUID(), source: 'WEB', geofence_mode_applied: 'NONE',
      geofence_status: 'NOT_REQUIRED', integrity_hash: 'a'.repeat(64),
    }).select('id'));
    await single(admin.from('company_nsr_counters').update({ last_nsr: nsr }).eq('company_id', comp).select('company_id'));
  }

  beforeAll(async () => {
    // Organizações, empresas, filiais e escalas
    const orgs = await single<{ id: string; slug: string }[]>(admin.from('organizations').insert([
      { name: `Org X A0301 ${tag}`, slug: `org-x-a0301-${tag}` },
      { name: `Org Y A0301 ${tag}`, slug: `org-y-a0301-${tag}` },
    ]).select('id,slug'));
    org.X = orgs.find((o) => o.slug.startsWith('org-x'))!.id;
    org.Y = orgs.find((o) => o.slug.startsWith('org-y'))!.id;
    label.set(org.X, 'X');
    label.set(org.Y, 'Y');
    for (const [key, orgKey, n] of [['A', 'X', 1], ['B', 'X', 2], ['Y', 'Y', 3]] as const) {
      company[key] = (await single<{ id: string }>(admin.from('companies').insert({
        organization_id: org[orgKey], legal_name: `Empresa ${key} A0301 ${tag} Ltda`, trade_name: `Empresa ${key}`,
        cnpj: cnpjFrom(seed + n), time_bank_policy: 'BANK_6M',
      }).select('id').single())).id;
      label.set(company[key], key);
    }
    for (const [key, comp, orgKey] of [['A1', 'A', 'X'], ['B1', 'B', 'X'], ['Y1', 'Y', 'Y']] as const) {
      branch[key] = (await single<{ id: string }>(admin.from('branches').insert({
        organization_id: org[orgKey], company_id: company[comp], name: `Filial ${key}`, geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
      }).select('id').single())).id;
      label.set(branch[key], key);
    }
    for (const orgKey of ['X', 'Y'] as const) {
      schedule[orgKey] = (await single<{ id: string }>(admin.from('work_schedules').insert({
        organization_id: org[orgKey], name: `5x2 ${orgKey}`, schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
        entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
      }).select('id').single())).id;
      label.set(schedule[orgKey], orgKey);
    }
    for (const [key, orgKey] of [['X', 'X'], ['Y', 'Y']] as const) {
      holiday[key] = (await single<{ id: string }>(admin.from('holidays').insert({
        organization_id: org[orgKey], name: `Feriado ${key}`, holiday_date: '2026-11-20',
      }).select('id').single())).id;
      label.set(holiday[key], key);
    }

    // Usuários e vínculos
    for (const role of ROLES) u[role] = await signIn(`${role.toLowerCase()}-a0301-${tag}@test.local`);
    for (const role of ROLES) label.set(u[role].userId, role);
    const memberRole: Record<Exclude<Role, 'ownerY'>, string> = {
      owner: 'owner', admin: 'admin', hr: 'hr', manager: 'manager',
      empA: 'employee', empB: 'employee', duo: 'employee', susp: 'employee', desl: 'employee',
    };
    await single(admin.from('organization_members').insert([
      ...Object.entries(memberRole).map(([role, r]) => ({ organization_id: org.X, user_id: u[role as Role].userId, role: r })),
      { organization_id: org.Y, user_id: u.ownerY.userId, role: 'owner' },
    ]).select('id'));

    // Colaboradores: duo tem contrato nas duas empresas; eNew ainda sem conta (convite).
    await newEmployee('eA', 'X', company.A, branch.A1, schedule.X, u.empA.userId);
    await newEmployee('eB', 'X', company.B, branch.B1, schedule.X, u.empB.userId);
    await newEmployee('eDuoA', 'X', company.A, branch.A1, schedule.X, u.duo.userId);
    await newEmployee('eDuoB', 'X', company.B, branch.B1, schedule.X, u.duo.userId);
    await newEmployee('eSusp', 'X', company.A, branch.A1, schedule.X, u.susp.userId);
    await newEmployee('eDesl', 'X', company.A, branch.A1, schedule.X, u.desl.userId);
    await newEmployee('eNew', 'X', company.B, branch.B1, schedule.X, null);
    await newEmployee('eY', 'Y', company.Y, branch.Y1, schedule.Y, null);

    // Marcações, ajustes, férias e sobreaviso de cada colaborador (feitos pelo RH da organização).
    const people: [string, 'X' | 'Y', string, string][] = [
      ['eA', 'X', company.A, branch.A1], ['eB', 'X', company.B, branch.B1], ['eDuoA', 'X', company.A, branch.A1],
      ['eDuoB', 'X', company.B, branch.B1], ['eSusp', 'X', company.A, branch.A1], ['eDesl', 'X', company.A, branch.A1],
      ['eY', 'Y', company.Y, branch.Y1],
    ];
    for (const [key, orgKey, comp, br] of people) {
      await punchFor(key, comp, orgKey, br);
      const actor = orgKey === 'X' ? u.hr : u.ownerY;
      const adj = await actor.client.rpc('request_punch_adjustment', {
        p_adjustment_type: 'INCLUDE_PUNCH', p_shift_date: '2026-03-11', p_reason: 'Inclusão de teste da matriz',
        p_organization_id: org[orgKey], p_employee_id: emp[key],
        p_requested_punched_at: '2026-03-11T11:00:00Z', p_requested_punch_type: 'IN',
      });
      expect(adj.error, `ajuste ${key}`).toBeNull();
      label.set(adj.data.id, key);
      const vac = await actor.client.rpc('request_vacation', {
        p_acquisition_start: '2025-01-02', p_acquisition_end: '2026-01-01', p_entitled_days: 30,
        p_start_date: '2026-08-10', p_end_date: '2026-08-23', p_abono_pecuniario_days: 0,
        p_organization_id: org[orgKey], p_employee_id: emp[key],
      });
      expect(vac.error, `férias ${key}`).toBeNull();
      const shift = await actor.client.from('on_call_shifts').insert({
        organization_id: org[orgKey], company_id: comp, employee_id: emp[key], created_by_user_id: actor.userId,
        starts_at: '2026-07-04T12:00:00Z', ends_at: '2026-07-04T14:00:00Z',
      });
      expect(shift.error, `sobreaviso ${key}`).toBeNull();
    }

    // Espelho fechado (e banco de horas) de eA em fevereiro.
    serverClient = u.hr.client;
    const closure = await buildEmployeeMonthClosure(org.X, emp.eA!, '2026-02');
    if (!closure) throw new Error('sem colaborador eA');
    const closed = await u.hr.client.rpc('close_monthly_timesheet', verifiedClosureArgs({
      organizationId: org.X, companyId: company.A, employeeId: emp.eA!, referenceMonth: '2026-02',
      snapshot: closure.snapshotJson, totals: closure.totalsJson,
    }, u.hr.userId, process.env.CLOSURE_HMAC_KEY ?? ''));
    expect(closed.error).toBeNull();

    // Mural: organização inteira, só a empresa A, só a filial B1, expirado; e um aviso em Y.
    const publish = async (key: string, who: Authed, orgId: string, extra: Record<string, unknown> = {}) => {
      const { data, error } = await who.client.rpc('create_notice', {
        p_organization_id: orgId, p_title: `Aviso ${key} ${tag}`, p_body: 'Mural da matriz A03-01', p_requires_ack: true, ...extra,
      });
      expect(error, `aviso ${key}`).toBeNull();
      notice[key] = data.id;
      label.set(data.id, key);
    };
    await publish('nOrg', u.hr, org.X);
    await publish('nCompA', u.hr, org.X, { p_company_id: company.A });
    await publish('nBranchB1', u.hr, org.X, { p_company_id: company.B, p_branch_id: branch.B1 });
    await publish('nExpired', u.hr, org.X);
    await publish('nY', u.ownerY, org.Y);
    await single(admin.from('notices').update({
      published_at: new Date(Date.now() - 3_600_000).toISOString(), expires_at: new Date(Date.now() - 60_000).toISOString(),
    }).eq('id', notice.nExpired).select('id'));
    for (const who of [u.empA, u.empB]) {
      const ack = await who.client.rpc('acknowledge_notice', { p_notice_id: notice.nOrg });
      expect(ack.error).toBeNull();
    }

    // Convite para eNew; depois, suspensão de susp e desligamento de desl.
    const inv = await u.hr.client.rpc('create_employee_invitation', { p_employee_id: emp.eNew, p_expires_hours: 24 });
    expect(inv.error).toBeNull();
    await single(admin.from('organization_members').update({ active: false }).eq('organization_id', org.X).eq('user_id', u.susp.userId).select('id'));
    await single(admin.from('employees').update({ active: false, terminated_at: '2026-04-30' }).eq('id', emp.eDesl).select('id'));
  }, 120_000);

  // ------------------------------------------------------------------------------------------
  // 1. Leitura: conjunto exato de registros visíveis por papel.
  // ------------------------------------------------------------------------------------------
  const XEMP = ['eA', 'eB', 'eDuoA', 'eDuoB', 'eSusp', 'eDesl'];
  const byEmployee = (privileged: string[]): Record<Role, string[]> => ({
    owner: privileged, admin: privileged, hr: privileged, manager: privileged,
    empA: ['eA'], empB: ['eB'], duo: ['eDuoA', 'eDuoB'], susp: [], desl: [], ownerY: ['eY'],
  });
  const orgLevel: Record<Role, string[]> = {
    owner: ['X'], admin: ['X'], hr: ['X'], manager: ['X'], empA: ['X'], empB: ['X'], duo: ['X'], susp: [], desl: [], ownerY: ['Y'],
  };
  const adminHrOnly = (x: string[], y: string[]): Record<Role, string[]> => ({
    owner: x, admin: x, hr: x, manager: [], empA: [], empB: [], duo: [], susp: [], desl: [], ownerY: y,
  });
  const privilegedOnly = (x: string[], y: string[]): Record<Role, string[]> => ({
    owner: x, admin: x, hr: x, manager: x, empA: [], empB: [], duo: [], susp: [], desl: [], ownerY: y,
  });

  type ReadSpec = {
    table: string; key: (row: Record<string, unknown>) => string | undefined;
    expected: Record<Role, string[]> | 'DENIED'; filter?: 'scenario'; columns?: string;
  };
  const byEmp = (r: Record<string, unknown>) => label.get(String(r.employee_id));
  const byOrg = (r: Record<string, unknown>) => label.get(String(r.organization_id));
  const READS: ReadSpec[] = [
    { table: 'organizations', key: (r) => label.get(String(r.id)), expected: orgLevel },
    { table: 'companies', key: (r) => label.get(String(r.id)), expected: { ...mapOrg(orgLevel, ['A', 'B'], ['Y']) } },
    { table: 'branches', key: (r) => label.get(String(r.id)), expected: { ...mapOrg(orgLevel, ['A1', 'B1'], ['Y1']) } },
    { table: 'work_schedules', key: (r) => label.get(String(r.id)), expected: orgLevel },
    { table: 'holidays', key: (r) => label.get(String(r.id)), expected: orgLevel },
    { table: 'employees', key: (r) => label.get(String(r.id)), expected: byEmployee([...XEMP, 'eNew']) },
    {
      table: 'organization_members', key: (r) => label.get(String(r.user_id)),
      expected: {
        owner: ['owner', 'admin', 'hr', 'manager', 'empA', 'empB', 'duo', 'susp', 'desl'],
        admin: ['owner', 'admin', 'hr', 'manager', 'empA', 'empB', 'duo', 'susp', 'desl'],
        hr: ['owner', 'admin', 'hr', 'manager', 'empA', 'empB', 'duo', 'susp', 'desl'],
        manager: ['owner', 'admin', 'hr', 'manager', 'empA', 'empB', 'duo', 'susp', 'desl'],
        empA: ['empA'], empB: ['empB'], duo: ['duo'], susp: [], desl: [], ownerY: ['ownerY'],
      },
    },
    { table: 'time_punches', key: byEmp, expected: byEmployee(XEMP) },
    { table: 'punch_adjustments', key: byEmp, expected: byEmployee(XEMP) },
    { table: 'vacation_requests', key: byEmp, expected: byEmployee(XEMP) },
    { table: 'on_call_shifts', key: byEmp, expected: byEmployee(XEMP) },
    { table: 'monthly_timesheets', key: byEmp, expected: { ...byEmployee(['eA']), empB: [], duo: [], ownerY: [] } },
    { table: 'time_bank_entries', key: byEmp, expected: { ...byEmployee(['eA']), empB: [], duo: [], ownerY: [] } },
    {
      table: 'notices', key: (r) => label.get(String(r.id)),
      expected: {
        owner: ['nOrg', 'nCompA', 'nBranchB1', 'nExpired'], admin: ['nOrg', 'nCompA', 'nBranchB1', 'nExpired'],
        hr: ['nOrg', 'nCompA', 'nBranchB1', 'nExpired'], manager: ['nOrg', 'nCompA', 'nBranchB1', 'nExpired'],
        empA: ['nOrg', 'nCompA'], empB: ['nOrg', 'nBranchB1'], duo: ['nOrg', 'nCompA', 'nBranchB1'], susp: [], desl: [], ownerY: ['nY'],
      },
    },
    { table: 'notice_acknowledgments', key: byEmp, expected: { ...byEmployee(['eA', 'eB']), duo: [], ownerY: [] } },
    { table: 'employee_invitations', key: byEmp, expected: adminHrOnly(['eNew'], []) },
    // Tabelas sem dado plantado neste cenário: o teste confere que nada de fora do papel aparece.
    { table: 'security_audit_events', key: byOrg, expected: adminHrOnly(['X'], ['Y']), filter: 'scenario' },
    { table: 'rep_fiscal_records', key: byOrg, expected: adminHrOnly(['X'], ['Y']), filter: 'scenario' },
    { table: 'rep_registrations', key: byOrg, expected: adminHrOnly(['X'], ['Y']), filter: 'scenario' },
    { table: 'fiscal_export_logs', key: byOrg, expected: adminHrOnly(['X'], ['Y']), filter: 'scenario' },
    { table: 'punch_rejected_attempts', key: byOrg, expected: privilegedOnly(['X'], ['Y']), filter: 'scenario' },
    // Redes da empresa (método NETWORK): só quem configura a filial lê; o colaborador não.
    { table: 'branch_networks', key: byOrg, expected: adminHrOnly(['X'], ['Y']), filter: 'scenario' },
    // Colunas de segredo (chave e TOTP) não têm GRANT: a leitura pede só as públicas.
    { table: 'totem_devices', key: byOrg, expected: privilegedOnly(['X'], ['Y']), filter: 'scenario', columns: 'id,organization_id' },
    { table: 'biometric_consents', key: byOrg, expected: { ...privilegedOnly(['X'], ['Y']), empA: ['X'], empB: ['X'], duo: ['X'] }, filter: 'scenario' },
    // Segredos e controles internos: nenhum papel autenticado lê.
    ...['company_nsr_counters', 'employee_biometric_templates', 'employee_totem_pins', 'kiosk_credential_lockouts',
      'totem_totp_redemptions', 'kiosk_unlock_events'].map((table) => ({ table, key: byOrg, expected: 'DENIED' as const })),
  ];

  function mapOrg(base: Record<Role, string[]>, x: string[], y: string[]): Record<Role, string[]> {
    return Object.fromEntries(ROLES.map((r) => [r, base[r].flatMap((o) => (o === 'X' ? x : o === 'Y' ? y : []))])) as Record<Role, string[]>;
  }

  it('toda tabela pública tem linha na matriz de leitura', async () => {
    // A lista vem da introspecção OpenAPI do PostgREST (tabelas expostas no schema public).
    const res = await fetch(`${SUPABASE_URL}/rest/v1/`, { headers: { apikey: SERVICE_ROLE_KEY, Authorization: `Bearer ${SERVICE_ROLE_KEY}` } });
    const spec = (await res.json()) as { definitions?: Record<string, unknown> };
    const exposed = Object.keys(spec.definitions ?? {}).filter((t) => !t.startsWith('v_'));
    const covered = new Set(READS.map((r) => r.table));
    expect(exposed.filter((t) => !covered.has(t)).sort()).toEqual([]);
  });

  it.each(READS.map((r) => [r.table, r] as const))('leitura de %s segue a matriz', async (_t, spec) => {
    const failures: string[] = [];
    for (const role of ROLES) {
      const { data: raw, error } = await u[role].client.from(spec.table).select(spec.columns ?? '*');
      const data = raw as unknown as Rows | null;
      if (spec.expected === 'DENIED') {
        if (!error || error.code !== '42501') failures.push(`${role}: esperado 42501, veio ${error?.code ?? `${data?.length ?? 0} linhas`}`);
        continue;
      }
      if (error) {
        failures.push(`${role}: erro ${error.code} ${error.message}`);
        continue;
      }
      const rows = data ?? [];
      const inScenario = spec.filter === 'scenario' ? rows.filter((r) => [org.X, org.Y].includes(String(r.organization_id))) : rows;
      const outside = rows.length - inScenario.length;
      const seen = [...new Set(inScenario.map((r) => spec.key(r) ?? '?'))].sort();
      const expected = [...spec.expected[role]].sort();
      if (spec.filter === 'scenario') {
        // Sem dado garantido: nada fora do esperado, e nada de outras organizações.
        if (seen.some((s) => !expected.includes(s)) || outside > 0) failures.push(`${role}: viu ${seen.join(',') || '∅'} (+${outside} de fora), permitido ${expected.join(',') || '∅'}`);
      } else if (JSON.stringify(seen) !== JSON.stringify(expected) || seen.includes('?')) {
        failures.push(`${role}: viu ${seen.join(',') || '∅'}, esperado ${expected.join(',') || '∅'}`);
      }
    }
    expect(failures).toEqual([]);
  });

  // ------------------------------------------------------------------------------------------
  // 2. Escrita direta: UPDATE sem mudança de valor (o PostgREST devolve a linha só se a
  //    política permitir), INSERT e DELETE onde há privilégio; nenhuma escrita em Y.
  // ------------------------------------------------------------------------------------------
  type WriteSpec = { name: string; allowed: readonly Role[]; run: (who: Authed) => Promise<{ ok: boolean; detail: string }> };
  const noopUpdate = (table: string, id: () => string, column: string, value: () => unknown) => async (who: Authed) => {
    const { data, error } = await who.client.from(table).update({ [column]: value() }).eq('id', id()).select('id');
    return { ok: !error && (data?.length ?? 0) === 1, detail: error ? `${error.code}` : `${data?.length ?? 0} linhas` };
  };

  const WRITES: WriteSpec[] = [
    { name: 'organizations UPDATE (X)', allowed: ['owner', 'admin'], run: noopUpdate('organizations', () => org.X, 'name', () => `Org X A0301 ${tag}`) },
    { name: 'companies UPDATE (A)', allowed: ADMIN_HR, run: noopUpdate('companies', () => company.A, 'trade_name', () => 'Empresa A') },
    { name: 'branches UPDATE (B1)', allowed: ADMIN_HR, run: noopUpdate('branches', () => branch.B1, 'name', () => 'Filial B1') },
    { name: 'work_schedules UPDATE (X)', allowed: ADMIN_HR, run: noopUpdate('work_schedules', () => schedule.X, 'name', () => '5x2 X') },
    { name: 'employees UPDATE (eB)', allowed: ADMIN_HR, run: noopUpdate('employees', () => emp.eB!, 'full_name', () => 'Colaborador eB A0301') },
    { name: 'holidays UPDATE (X)', allowed: ADMIN_HR, run: noopUpdate('holidays', () => holiday.X!, 'name', () => 'Feriado X') },
    {
      name: 'organization_members UPDATE (papel de empB)', allowed: ['owner', 'admin'],
      run: async (who) => {
        const { data, error } = await who.client.from('organization_members').update({ role: 'employee' })
          .eq('organization_id', org.X).eq('user_id', u.empB.userId).select('id');
        return { ok: !error && (data?.length ?? 0) === 1, detail: error ? `${error.code}` : `${data?.length ?? 0} linhas` };
      },
    },
    {
      name: 'holidays INSERT + DELETE', allowed: ADMIN_HR,
      run: async (who) => {
        const ins = await who.client.from('holidays').insert({ organization_id: org.X, name: `Temp ${randomUUID().slice(0, 4)}`, holiday_date: '2026-12-08' }).select('id');
        if (ins.error || !ins.data?.length) return { ok: false, detail: `insert ${ins.error?.code ?? '0 linhas'}` };
        const del = await who.client.from('holidays').delete().eq('id', ins.data[0]!.id).select('id');
        return { ok: !del.error && del.data?.length === 1, detail: `delete ${del.error?.code ?? del.data?.length}` };
      },
    },
    {
      name: 'on_call_shifts INSERT (eB)', allowed: P,
      run: async (who) => {
        const day = 10 + ROLES.indexOf(label.get(who.userId) as Role);
        const { data, error } = await who.client.from('on_call_shifts').insert({
          organization_id: org.X, company_id: company.B, employee_id: emp.eB, created_by_user_id: who.userId,
          // Fora do expediente (20h locais): sobreaviso não pode sobrepor a jornada.
          starts_at: `2026-07-${day}T23:00:00Z`, ends_at: `2026-07-${day}T23:59:00Z`,
        }).select('id');
        return { ok: !error && data?.length === 1, detail: error ? `${error.code}` : 'ok' };
      },
    },
    // Sem privilégio de escrita para authenticated: marcações, mural, ajustes, espelhos, auditoria.
    ...(['time_punches', 'notices', 'punch_adjustments', 'monthly_timesheets', 'vacation_requests', 'security_audit_events', 'employee_invitations'] as const)
      .map((table): WriteSpec => ({
        name: `${table} UPDATE direto`, allowed: [],
        run: async (who) => {
          const { data, error } = await who.client.from(table).update({ organization_id: org.X }).eq('organization_id', org.X).select('id');
          return { ok: !error && (data?.length ?? 0) > 0, detail: error ? `${error.code}` : `${data?.length ?? 0} linhas` };
        },
      })),
  ];

  it.each(WRITES.map((w) => [w.name, w] as const))('escrita direta: %s', async (_n, spec) => {
    const failures: string[] = [];
    for (const role of ROLES) {
      const { ok, detail } = await spec.run(u[role]);
      if (ok !== spec.allowed.includes(role)) failures.push(`${role}: ${ok ? 'gravou' : 'recusado'} (${detail})`);
    }
    expect(failures).toEqual([]);
  });

  it('nenhum papel de X altera registros de Y, nem o owner de Y altera X', async () => {
    const failures: string[] = [];
    const attempts: [string, string, string, unknown][] = [
      ['organizations', org.Y, 'name', `Org Y A0301 ${tag}`], ['companies', company.Y, 'trade_name', 'Empresa Y'],
      ['branches', branch.Y1, 'name', 'Filial Y1'], ['employees', emp.eY!, 'full_name', 'Colaborador eY A0301'],
      ['holidays', holiday.Y!, 'name', 'Feriado Y'],
    ];
    for (const role of ROLES.filter((r) => r !== 'ownerY')) {
      for (const [table, id, column, value] of attempts) {
        const { data } = await u[role].client.from(table).update({ [column]: value }).eq('id', id).select('id');
        if ((data?.length ?? 0) > 0) failures.push(`${role} alterou ${table} de Y`);
      }
    }
    for (const [table, id, column, value] of [['organizations', org.X, 'name', `Org X A0301 ${tag}`], ['employees', emp.eA!, 'full_name', 'Colaborador eA A0301']] as const) {
      const { data } = await u.ownerY.client.from(table).update({ [column]: value }).eq('id', id).select('id');
      if ((data?.length ?? 0) > 0) failures.push(`ownerY alterou ${table} de X`);
    }
    expect(failures).toEqual([]);
  });

  // ------------------------------------------------------------------------------------------
  // 3. Escrita por RPC: quem pode, e recusa sem efeito para os demais.
  // ------------------------------------------------------------------------------------------
  async function countRows(table: string, column: string, value: string) {
    const { count } = await admin.from(table).select('id', { count: 'exact', head: true }).eq(column, value);
    return count ?? 0;
  }

  it('create_notice: owner, admin, hr e manager publicam; os demais são recusados sem gravar', async () => {
    const failures: string[] = [];
    for (const role of ROLES) {
      const title = `RPC ${role} ${tag}`;
      const { error } = await u[role].client.rpc('create_notice', { p_organization_id: org.X, p_title: title, p_body: 'Teste de permissão' });
      const created = (await admin.from('notices').select('id').eq('title', title)).data?.length ?? 0;
      const allowed = (P as readonly Role[]).includes(role);
      if (allowed !== !error || created !== (allowed ? 1 : 0)) failures.push(`${role}: ${error?.message ?? 'ok'} / ${created} gravado(s)`);
    }
    expect(failures).toEqual([]);
  });

  it('acknowledge_notice respeita empresa e filial do aviso', async () => {
    const cases: [Role, string, string | null][] = [
      ['empA', 'nCompA', null], ['duo', 'nBranchB1', null],
      ['empB', 'nCompA', 'NOTICE_OUT_OF_SCOPE'], ['empA', 'nBranchB1', 'NOTICE_OUT_OF_SCOPE'],
      ['susp', 'nOrg', 'FORBIDDEN'], ['desl', 'nOrg', 'FORBIDDEN'], ['ownerY', 'nOrg', 'FORBIDDEN'],
    ];
    const failures: string[] = [];
    for (const [role, key, expected] of cases) {
      const before = await countRows('notice_acknowledgments', 'notice_id', notice[key]!);
      const { error } = await u[role].client.rpc('acknowledge_notice', { p_notice_id: notice[key] });
      const after = await countRows('notice_acknowledgments', 'notice_id', notice[key]!);
      const ok = expected === null ? !error && after === before + 1 : !!error?.message.includes(expected) && after === before;
      if (!ok) failures.push(`${role}/${key}: ${error?.message ?? 'ok'} (${before}→${after})`);
    }
    expect(failures).toEqual([]);
  });

  it('register_punch: só o titular com contrato ativo, sem ambiguidade', async () => {
    const cases: [Role, Record<string, unknown>, string | null][] = [
      ['empA', {}, null],
      ['duo', {}, 'AMBIGUOUS_EMPLOYMENT'],
      ['duo', { p_employee_id: 'eB' }, 'EMPLOYEE_INACTIVE'],
      ['susp', {}, 'EMPLOYEE_INACTIVE'], ['desl', {}, 'EMPLOYEE_INACTIVE'], ['manager', {}, 'EMPLOYEE_INACTIVE'],
    ];
    const failures: string[] = [];
    for (const [role, extra, expected] of cases) {
      const args: Record<string, unknown> = { p_idempotency_key: randomUUID(), p_source: 'WEB', ...extra };
      if (args.p_employee_id) args.p_employee_id = emp[String(args.p_employee_id)];
      const before = await countRows('time_punches', 'organization_id', org.X);
      const { error } = await u[role].client.rpc('register_punch', args);
      const after = await countRows('time_punches', 'organization_id', org.X);
      const ok = expected === null ? !error && after === before + 1 : !!error?.message.includes(expected) && after === before;
      if (!ok) failures.push(`${role} ${JSON.stringify(extra)}: ${error?.message ?? 'ok'} (${before}→${after})`);
    }
    expect(failures).toEqual([]);
  });

  it('ajuste e férias para outro colaborador: só owner, admin, hr e manager', async () => {
    const failures: string[] = [];
    const mondays = ['2026-09-14', '2026-09-28', '2026-10-19', '2026-11-09', '2026-11-23', '2026-12-07', '2027-01-11', '2027-01-25', '2027-02-08', '2027-02-22'];
    // Cada privilegiado pede para um colaborador diferente (CLT: até 3 períodos de férias por ciclo);
    // os demais tentam para outra pessoa (empB, para eA).
    const target: Record<Role, string> = {
      owner: 'eB', admin: 'eDuoB', hr: 'eNew', manager: 'eDuoA',
      empA: 'eB', empB: 'eA', duo: 'eB', susp: 'eB', desl: 'eB', ownerY: 'eB',
    };
    for (const [i, role] of ROLES.entries()) {
      const allowed = (P as readonly Role[]).includes(role);
      const who = emp[target[role]]!;
      const adjBefore = await countRows('punch_adjustments', 'employee_id', who);
      const adj = await u[role].client.rpc('request_punch_adjustment', {
        p_adjustment_type: 'INCLUDE_PUNCH', p_shift_date: '2026-03-12', p_reason: `Ajuste por ${role} na matriz`,
        p_organization_id: org.X, p_employee_id: who, p_requested_punched_at: `2026-03-12T1${i}:00:00Z`, p_requested_punch_type: 'IN',
      });
      const adjAfter = await countRows('punch_adjustments', 'employee_id', who);
      if (allowed !== !adj.error || adjAfter !== adjBefore + (allowed ? 1 : 0)) failures.push(`ajuste ${role}: ${adj.error?.message ?? 'ok'}`);

      const start = mondays[i]!;
      const end = new Date(Date.parse(`${start}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);
      const vacBefore = await countRows('vacation_requests', 'employee_id', who);
      const vac = await u[role].client.rpc('request_vacation', {
        p_acquisition_start: '2025-01-02', p_acquisition_end: '2026-01-01', p_entitled_days: 30,
        p_start_date: start, p_end_date: end, p_abono_pecuniario_days: 0, p_organization_id: org.X, p_employee_id: who,
      });
      const vacAfter = await countRows('vacation_requests', 'employee_id', who);
      if (allowed !== !vac.error || vacAfter !== vacBefore + (allowed ? 1 : 0)) failures.push(`férias ${role}: ${vac.error?.message ?? 'ok'}`);
    }
    expect(failures).toEqual([]);
  });

  it('revisão de ajuste: só owner, admin, hr e manager; recusa mantém PENDING', async () => {
    const failures: string[] = [];
    for (const [i, role] of ROLES.entries()) {
      const created = await u.hr.client.rpc('request_punch_adjustment', {
        p_adjustment_type: 'INCLUDE_PUNCH', p_shift_date: '2026-03-13', p_reason: `Revisão por ${role} na matriz`,
        p_organization_id: org.X, p_employee_id: emp.eB, p_requested_punched_at: `2026-03-13T1${i}:00:00Z`, p_requested_punch_type: 'IN',
      });
      expect(created.error).toBeNull();
      const { error } = await u[role].client.rpc('review_punch_adjustment', { p_adjustment_id: created.data.id, p_decision: 'APPROVED' });
      const { data: row } = await admin.from('punch_adjustments').select('status').eq('id', created.data.id).single();
      const allowed = (P as readonly Role[]).includes(role);
      if (allowed !== !error || row?.status !== (allowed ? 'APPROVED' : 'PENDING')) failures.push(`${role}: ${error?.message ?? 'ok'} → ${row?.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('convite e fechamento: só owner, admin e hr', async () => {
    const failures: string[] = [];
    for (const role of ROLES) {
      const allowed = (ADMIN_HR as readonly Role[]).includes(role);
      const before = await countRows('employee_invitations', 'employee_id', emp.eNew!);
      const { error } = await u[role].client.rpc('create_employee_invitation', { p_employee_id: emp.eNew, p_expires_hours: 24 });
      const after = await countRows('employee_invitations', 'employee_id', emp.eNew!);
      if (allowed !== !error || after !== before + (allowed ? 1 : 0)) failures.push(`convite ${role}: ${error?.message ?? 'ok'}`);
    }
    // Fechamento: manager e colaboradores recusados antes de qualquer conferência do snapshot.
    for (const role of ['manager', 'empA', 'ownerY'] as const) {
      const { error } = await u[role].client.rpc('close_monthly_timesheet', {
        p_employee_id: emp.eA, p_reference_month: '2026-01', p_snapshot: '{}', p_totals: '{}',
        p_timesheet_hash: 'f'.repeat(64), p_proof: 'x',
      });
      if (!error?.message.includes('FORBIDDEN')) failures.push(`fechamento ${role}: ${error?.message ?? 'ok'}`);
    }
    expect(await countRows('monthly_timesheets', 'employee_id', emp.eA!)).toBe(1);
    expect(failures).toEqual([]);
  });

  it('trilha de auditoria por RPC: só owner, admin e hr da própria organização', async () => {
    const failures: string[] = [];
    for (const role of ROLES) {
      const { data, error } = await u[role].client.rpc('list_security_audit_events', { p_organization_id: org.X, p_limit: 5 });
      const allowed = (ADMIN_HR as readonly Role[]).includes(role);
      if (allowed ? !!error : !error && Array.isArray(data) && data.length > 0) failures.push(`${role}: ${error?.message ?? `${(data as Rows)?.length} eventos`}`);
    }
    expect(failures).toEqual([]);
  });
});
