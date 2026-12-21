import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { verifierDb } from './support/env';
import { PASSWORD } from './support/users';

// A03-03: rotas e páginas da aplicação com sessões reais de duas organizações. Recurso de
// outra organização responde igual a um ID inexistente (sem oráculo de existência), e toda
// recusa é conferida sem efeito no banco. As respostas ficam registradas em
// docs/matriz-autorizacao.md (seção "Rotas da aplicação").
test.describe.configure({ mode: 'default' });

const tag = randomUUID().slice(0, 8);
const seed = Math.floor(Math.random() * 300_000) + 2_600_000;
const db = verifierDb() as unknown as SupabaseClient;
const X = {} as Record<string, string> & { org: string; empX: string };
const Y: Record<string, string> = {};
const users = {
  hrX: `hrx-a0303-${tag}@test.local`, managerX: `mgrx-a0303-${tag}@test.local`, empX: `empx-a0303-${tag}@test.local`,
  hrY: `hry-a0303-${tag}@test.local`, empY: `empy-a0303-${tag}@test.local`,
} as const;
type Actor = keyof typeof users;
const ctx = {} as Record<Actor, BrowserContext>;
const cpf: Record<string, string> = {};
const log: string[] = [];
let baseURL = '';

function cpfFrom(n: number): string {
  const digits = Array.from(String(100_000_000 + (n % 899_999_999)).padStart(9, '0'), Number);
  for (const len of [9, 10]) {
    const sum = digits.slice(0, len).reduce((acc, d, i) => acc + d * (len + 1 - i), 0);
    const r = (sum * 10) % 11;
    digits.push(r === 10 ? 0 : r);
  }
  return digits.join('');
}

function cnpjFrom(n: number): string {
  const digits = Array.from(`${String(10_000_000 + (n % 89_999_999)).padStart(8, '0')}0001`, Number);
  for (const weights of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const r = digits.reduce((acc, d, i) => acc + d * weights[i]!, 0) % 11;
    digits.push(r < 2 ? 0 : 11 - r);
  }
  return digits.join('');
}

async function one<T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q;
  if (error || !data) throw new Error(error?.message ?? 'vazio');
  return data as T;
}

type Res = { status: number; code: string | null; message: string | null; failed?: string[] };
async function call(req: APIRequestContext, method: string, url: string, body?: unknown): Promise<Res> {
  const res = await req.fetch(url, {
    method, maxRedirects: 0,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, data: JSON.stringify(body) }),
  });
  const json = (res.headers()['content-type'] ?? '').includes('json') ? await res.json().catch(() => null) : null;
  const out: Res = { status: res.status(), code: json?.code ?? null, message: json?.message ?? null };
  // Aprovação em lote responde 200 com falhas por item: as mensagens também não podem diferir.
  if (Array.isArray(json?.failed)) out.failed = (json.failed as { message: string }[]).map((f) => f.message);
  return out;
}

async function login(browser: Browser, baseURL: string, email: string) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL(/\/(painel|inicio)$/);
  await page.close();
  return context;
}

// Estado de X que qualquer recusa poderia alterar.
async function snapshotX() {
  const q = async (table: string, cols: string, column = 'organization_id') =>
    (await db.from(table).select(cols).eq(column, X.org).order('id')).data;
  return {
    companies: await q('companies', 'id,trade_name,active'),
    branches: await q('branches', 'id,name,active'),
    employees: await q('employees', 'id,full_name,active,terminated_at,user_id'),
    schedules: await q('work_schedules', 'id,name,active'),
    holidays: await q('holidays', 'id,name'),
    notices: await q('notices', 'id,active,archived_at'),
    acks: await q('notice_acknowledgments', 'id'),
    adjustments: await q('punch_adjustments', 'id,status'),
    vacations: await q('vacation_requests', 'id,status'),
    onCall: await q('on_call_shifts', 'id,status'),
    timesheets: await q('monthly_timesheets', 'id,signed_at'),
    invitations: await q('employee_invitations', 'id,revoked_at,claimed_at'),
    devices: await q('totem_devices', 'id,active'),
    punches: await q('time_punches', 'id'),
    consents: await q('biometric_consents', 'id,status'),
    pins: (await db.from('employee_totem_pins').select('employee_id').in('employee_id', [X.empX, X.empX2])).data,
    exports: await q('fiscal_export_logs', 'id'),
  };
}

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  baseURL = String(testInfo.project.use.baseURL);
  const orgs = await one<{ id: string; slug: string }[]>(db.from('organizations').insert([
    { name: `Org X A0303 ${tag}`, slug: `org-x-a0303-${tag}` }, { name: `Org Y A0303 ${tag}`, slug: `org-y-a0303-${tag}` },
  ]).select('id,slug'));
  X.org = orgs.find((o) => o.slug.startsWith('org-x'))!.id;
  Y.org = orgs.find((o) => o.slug.startsWith('org-y'))!.id;
  for (const [T, n] of [[X, 1], [Y, 2]] as const) {
    T.company = (await one<{ id: string }>(db.from('companies').insert({
      organization_id: T.org, legal_name: `Empresa ${n} A0303 ${tag} Ltda`, trade_name: `Empresa ${n}`, cnpj: cnpjFrom(seed + n), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    T.branch = (await one<{ id: string }>(db.from('branches').insert({
      organization_id: T.org, company_id: T.company, name: `Filial ${n}`, geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single())).id;
    T.schedule = (await one<{ id: string }>(db.from('work_schedules').insert({
      organization_id: T.org, name: `5x2 ${n}`, schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
    }).select('id').single())).id;
  }
  const ids = {} as Record<Actor, string>;
  for (const [actor, email] of Object.entries(users) as [Actor, string][]) {
    const created = await db.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
    if (created.error) throw new Error(created.error.message);
    ids[actor] = created.data.user!.id;
  }
  await one(db.from('organization_members').insert([
    { organization_id: X.org, user_id: ids.hrX, role: 'hr' }, { organization_id: X.org, user_id: ids.managerX, role: 'manager' },
    { organization_id: X.org, user_id: ids.empX, role: 'employee' }, { organization_id: Y.org, user_id: ids.hrY, role: 'hr' },
    { organization_id: Y.org, user_id: ids.empY, role: 'employee' },
  ]).select('id'));
  const employee = async (T: Record<string, string>, key: string, userId: string | null, n: number) => {
    cpf[key] = cpfFrom(seed + 10 + n);
    T[key] = (await one<{ id: string }>(db.from('employees').insert({
      organization_id: T.org, company_id: T.company, branch_id: T.branch, work_schedule_id: T.schedule,
      full_name: `Colaborador ${key}`, cpf: cpf[key], admission_date: '2025-01-02', user_id: userId,
    }).select('id').single())).id;
  };
  await employee(X, 'empX', ids.empX, 1);
  await employee(X, 'empX2', null, 2);
  await employee(X, 'eNew', null, 3);
  await employee(Y, 'empY', ids.empY, 4);
  // Marcação de empX2 (sem conta) direto no banco, com NSR sequencial.
  const { data: counter } = await db.from('company_nsr_counters').select('last_nsr').eq('company_id', X.company).single();
  const nsr = Number((counter as { last_nsr: number }).last_nsr) + 1;
  X.punchX2 = (await one<{ id: string }>(db.from('time_punches').insert({
    organization_id: X.org, company_id: X.company, employee_id: X.empX2, branch_id: X.branch, nsr,
    punched_at: '2026-03-10T12:00:00Z', idempotency_key: randomUUID(), source: 'WEB', geofence_mode_applied: 'NONE',
    geofence_status: 'NOT_REQUIRED', integrity_hash: 'c'.repeat(64),
  }).select('id').single())).id;
  await one(db.from('company_nsr_counters').update({ last_nsr: nsr }).eq('company_id', X.company).select('company_id'));

  for (const actor of Object.keys(users) as Actor[]) ctx[actor] = await login(browser, baseURL, users[actor]);

  // Dados de X criados pela própria aplicação (controle positivo das rotas).
  const hr = ctx.hrX.request;
  const emp = ctx.empX.request;
  const ok = async (label: string, r: Promise<Res>) => {
    const res = await r;
    expect(res.status, `${label}: ${JSON.stringify(res)}`).toBeLessThan(300);
  };
  await ok('punch', call(emp, 'POST', '/api/punches', { idempotencyKey: randomUUID(), source: 'WEB' }));
  await ok('ajuste', call(emp, 'POST', '/api/adjustments', {
    adjustmentType: 'INCLUDE_PUNCH', shiftDate: '2026-03-11', reason: 'Inclusão de teste A03-03',
    requestedPunchedAt: '2026-03-11T11:00:00Z', requestedPunchType: 'IN',
  }));
  await ok('férias', call(emp, 'POST', '/api/vacations', {
    acquisitionStart: '2025-01-02', acquisitionEnd: '2026-01-01', startDate: '2026-08-10', endDate: '2026-08-23',
  }));
  await ok('sobreaviso', call(hr, 'POST', '/api/on-call', {
    companyId: X.company, employeeId: X.empX, startsAt: '2026-07-04T12:00:00Z', endsAt: '2026-07-04T14:00:00Z',
  }));
  await ok('aviso', call(hr, 'POST', '/api/notices', { title: `Aviso A0303 ${tag}`, body: 'Mural da organização X' }));
  await ok('feriado', call(hr, 'POST', '/api/admin/holidays', { holidayDate: '2026-11-20', name: 'Feriado X' }));
  await ok('convite', call(hr, 'POST', '/api/invitations', { employeeId: X.eNew }));
  await ok('totem', call(hr, 'POST', '/api/totem/devices', { branchId: X.branch, name: 'Totem X' }));
  await ok('fechamento', call(hr, 'POST', '/api/timesheets/close', { employeeId: X.empX, referenceMonth: '2026-02' }));

  const pick = async (table: string, extra: Record<string, string> = {}) => {
    let q = db.from(table).select('id').eq('organization_id', X.org);
    for (const [k, v] of Object.entries(extra)) q = q.eq(k, v);
    return (await one<{ id: string }>(q.limit(1).single())).id;
  };
  X.punch = await pick('time_punches', { employee_id: X.empX });
  X.adjustment = await pick('punch_adjustments');
  X.vacation = await pick('vacation_requests');
  X.onCall = await pick('on_call_shifts');
  X.notice = await pick('notices');
  X.holiday = await pick('holidays');
  X.device = await pick('totem_devices');
  X.timesheet = await pick('monthly_timesheets');
});

test.afterAll(async () => {
  for (const c of Object.values(ctx)) await c?.close();
  console.log(`\nA03-03 respostas registradas:\n${log.join('\n')}`);
});

// ------------------------------------------------------------------------------------------
// 1. Outra organização: recurso de X responde igual a ID inexistente, sem efeito.
// ------------------------------------------------------------------------------------------
type Probe = { name: string; actor: Actor; method: string; url: (ids: Record<string, string>) => string; body?: (ids: Record<string, string>) => unknown };
const embedding = Array.from({ length: 128 }, (_, i) => (i % 7) / 10);
const CROSS: Probe[] = [
  { name: 'PATCH empresa', actor: 'hrY', method: 'PATCH', url: () => '/api/admin/companies', body: (i) => ({ id: i.company, tradeName: 'Invasão' }) },
  { name: 'PATCH filial', actor: 'hrY', method: 'PATCH', url: () => '/api/admin/branches', body: (i) => ({ id: i.branch, name: 'Invasão' }) },
  { name: 'PATCH colaborador', actor: 'hrY', method: 'PATCH', url: () => '/api/admin/employees', body: (i) => ({ id: i.empX, fullName: 'Invasão' }) },
  { name: 'PATCH escala', actor: 'hrY', method: 'PATCH', url: () => '/api/admin/schedules', body: (i) => ({ id: i.schedule, name: 'Invasão' }) },
  { name: 'DELETE feriado', actor: 'hrY', method: 'DELETE', url: () => '/api/admin/holidays', body: (i) => ({ id: i.holiday }) },
  { name: 'POST filial em empresa alheia', actor: 'hrY', method: 'POST', url: () => '/api/admin/branches', body: (i) => ({ companyId: i.company, name: 'Invasão', geofenceMode: 'NONE' }) },
  {
    name: 'POST colaborador em empresa alheia', actor: 'hrY', method: 'POST', url: () => '/api/admin/employees',
    body: (i) => ({ companyId: i.company, branchId: i.branch, workScheduleId: i.schedule, fullName: 'Invasão', cpf: cpfFrom(seed + 99), admissionDate: '2026-01-05' }),
  },
  { name: 'PATCH aviso (arquivar)', actor: 'hrY', method: 'PATCH', url: () => '/api/notices', body: (i) => ({ noticeId: i.notice }) },
  { name: 'POST confirmar aviso', actor: 'empY', method: 'POST', url: (i) => `/api/notices/${i.notice}/ack` },
  { name: 'POST revisar ajuste', actor: 'hrY', method: 'POST', url: (i) => `/api/adjustments/${i.adjustment}/review`, body: () => ({ decision: 'APPROVED' }) },
  { name: 'POST cancelar ajuste', actor: 'hrY', method: 'POST', url: (i) => `/api/adjustments/${i.adjustment}/cancel` },
  { name: 'POST revisar férias', actor: 'hrY', method: 'POST', url: (i) => `/api/vacations/${i.vacation}/review`, body: () => ({ decision: 'APPROVED' }) },
  { name: 'POST cancelar férias', actor: 'hrY', method: 'POST', url: (i) => `/api/vacations/${i.vacation}/cancel` },
  { name: 'PATCH cancelar sobreaviso', actor: 'hrY', method: 'PATCH', url: () => '/api/on-call', body: (i) => ({ id: i.onCall }) },
  {
    name: 'POST sobreaviso para colaborador alheio', actor: 'hrY', method: 'POST', url: () => '/api/on-call',
    body: (i) => ({ companyId: i.company, employeeId: i.empX, startsAt: '2026-07-11T12:00:00Z', endsAt: '2026-07-11T13:00:00Z' }),
  },
  { name: 'POST fechar espelho alheio', actor: 'hrY', method: 'POST', url: () => '/api/timesheets/close', body: (i) => ({ employeeId: i.empX, referenceMonth: '2026-03' }) },
  { name: 'POST assinar espelho alheio', actor: 'empY', method: 'POST', url: (i) => `/api/timesheets/${i.timesheet}/sign`, body: () => ({ cpfConfirmation: cpfFrom(seed + 11) }) },
  { name: 'POST convite para colaborador alheio', actor: 'hrY', method: 'POST', url: () => '/api/invitations', body: (i) => ({ employeeId: i.eNew }) },
  { name: 'PATCH revogar totem alheio', actor: 'hrY', method: 'PATCH', url: () => '/api/totem/devices', body: (i) => ({ deviceId: i.device }) },
  { name: 'POST totem em filial alheia', actor: 'hrY', method: 'POST', url: () => '/api/totem/devices', body: (i) => ({ branchId: i.branch, name: 'Invasão' }) },
  { name: 'POST PIN de colaborador alheio', actor: 'hrY', method: 'POST', url: () => '/api/totem/pin', body: (i) => ({ pin: '482915', employeeId: i.empX }) },
  { name: 'POST desbloquear totem alheio', actor: 'hrY', method: 'POST', url: () => '/api/totem/lockouts', body: (i) => ({ scope: 'DEVICE', subjectId: i.device, reason: 'Tentativa indevida' }) },
  { name: 'POST consentimento biométrico alheio', actor: 'hrY', method: 'POST', url: () => '/api/lgpd/biometrics/consent', body: (i) => ({ accepted: true, employeeId: i.empX }) },
  { name: 'POST cadastro biométrico alheio', actor: 'hrY', method: 'POST', url: () => '/api/lgpd/biometrics/enroll', body: (i) => ({ employeeId: i.empX, embedding }) },
  { name: 'POST revogar biometria alheia', actor: 'hrY', method: 'POST', url: () => '/api/lgpd/biometrics/revoke', body: (i) => ({ employeeId: i.empX, reason: 'Tentativa indevida' }) },
  { name: 'POST aprovação em lote alheia', actor: 'hrY', method: 'POST', url: () => '/api/approvals/batch-review', body: (i) => ({ decision: 'APPROVED', items: [{ kind: 'ADJUSTMENT', id: i.adjustment }, { kind: 'VACATION', id: i.vacation }] }) },
  { name: 'POST lembrete de assinatura alheio', actor: 'hrY', method: 'POST', url: () => '/api/approvals/remind-unsigned', body: (i) => ({ referenceMonth: '2026-02', companyId: i.company }) },
  {
    name: 'POST ajuste para colaborador alheio', actor: 'hrY', method: 'POST', url: () => '/api/adjustments',
    body: (i) => ({ adjustmentType: 'INCLUDE_PUNCH', shiftDate: '2026-03-12', reason: 'Tentativa indevida A03-03', employeeId: i.empX, requestedPunchedAt: '2026-03-12T11:00:00Z', requestedPunchType: 'IN' }),
  },
  {
    name: 'POST férias para colaborador alheio', actor: 'hrY', method: 'POST', url: () => '/api/vacations',
    body: (i) => ({ acquisitionStart: '2025-01-02', acquisitionEnd: '2026-01-01', startDate: '2026-09-14', endDate: '2026-09-18', employeeId: i.empX }),
  },
  { name: 'POST marcação para colaborador alheio', actor: 'hrY', method: 'POST', url: () => '/api/punches', body: (i) => ({ idempotencyKey: randomUUID(), employeeId: i.empX }) },
  { name: 'GET PDF de marcação alheia (RH)', actor: 'hrY', method: 'GET', url: (i) => `/api/pdf/punch/${i.punch}` },
  { name: 'GET PDF de marcação alheia (colaborador)', actor: 'empY', method: 'GET', url: (i) => `/api/pdf/punch/${i.punch}` },
  { name: 'GET PDF de espelho alheio', actor: 'hrY', method: 'GET', url: (i) => `/api/pdf/timesheet/${i.timesheet}` },
  { name: 'GET folha de empresa alheia', actor: 'hrY', method: 'GET', url: (i) => `/api/payroll/export?companyId=${i.company}&month=2026-02&format=csv` },
  { name: 'GET AFD de empresa alheia', actor: 'hrY', method: 'GET', url: (i) => `/api/fiscal/afd?companyId=${i.company}&start=2026-02-01&end=2026-02-28` },
  { name: 'GET AEJ de empresa alheia', actor: 'hrY', method: 'GET', url: (i) => `/api/fiscal/aej?companyId=${i.company}&month=2026-02` },
];

const randomIds = () => new Proxy({} as Record<string, string>, { get: (cache, key: string) => (cache[key] ??= randomUUID()) });

for (const probe of CROSS) {
  test(`outra organização: ${probe.name}`, async () => {
    const req = ctx[probe.actor].request;
    const ghost = randomIds();
    const missing = await call(req, probe.method, probe.url(ghost), probe.body?.(ghost));
    const before = await snapshotX();
    const foreign = await call(req, probe.method, probe.url(X), probe.body?.(X));
    log.push(`| ${probe.name} | ${probe.actor} | ${foreign.status} ${foreign.code ?? ''} | ${missing.status} ${missing.code ?? ''} |`);
    expect(await snapshotX(), 'a recusa não pode alterar X').toEqual(before);
    expect([foreign.status, missing.status].filter((st) => st >= 500), 'recusa não é erro interno').toEqual([]);
    expect(foreign, 'recurso alheio deve responder igual a ID inexistente').toEqual(missing);
    expect(foreign.status >= 400 || (foreign.failed?.length ?? 0) > 0, 'recurso alheio não pode ser aceito').toBe(true);
  });
}

// ------------------------------------------------------------------------------------------
// 2. Organização ativa forjada.
// ------------------------------------------------------------------------------------------
test('cookie de organização ativa forjado é ignorado', async () => {
  await ctx.hrY.addCookies([{ name: 'np_active_org_id', value: X.org, url: baseURL }]);
  const before = await snapshotX();
  const res = await call(ctx.hrY.request, 'PATCH', '/api/admin/employees', { id: X.empX, fullName: 'Invasão' });
  const ghost = await call(ctx.hrY.request, 'PATCH', '/api/admin/employees', { id: randomUUID(), fullName: 'Invasão' });
  expect(res).toEqual(ghost);
  const live = await ctx.hrY.request.get('/api/panel/live-status');
  expect(JSON.stringify(await live.json().catch(() => ({})))).not.toContain(X.empX);
  expect(await snapshotX()).toEqual(before);
  await ctx.hrY.clearCookies({ name: 'np_active_org_id' });
});

test('organizationId de outra organização no corpo: 403 ORG_MISMATCH sem efeito', async () => {
  const before = await snapshotX();
  const res = await call(ctx.hrY.request, 'POST', '/api/adjustments', {
    adjustmentType: 'INCLUDE_PUNCH', shiftDate: '2026-03-12', reason: 'Tentativa indevida A03-03', organizationId: X.org,
    employeeId: X.empX, requestedPunchedAt: '2026-03-12T11:00:00Z', requestedPunchType: 'IN',
  });
  expect(res).toMatchObject({ status: 403, code: 'ORG_MISMATCH' });
  expect(await snapshotX()).toEqual(before);
});

test('cabeçalho x-active-org divergente do cookie: 409 ORG_CHANGED', async () => {
  const req = ctx.hrY.request;
  expect((await call(req, 'POST', '/api/active-org', { organizationId: Y.org })).status).toBe(200);
  const res = await req.fetch('/api/notices', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-active-org': X.org },
    data: JSON.stringify({ title: 'Invasão por cabeçalho', body: 'Não deve gravar' }),
  });
  expect(res.status()).toBe(409);
  expect((await res.json()).code).toBe('ORG_CHANGED');
});

// ------------------------------------------------------------------------------------------
// 3. Dentro de X, por papel.
// ------------------------------------------------------------------------------------------
const MANAGER_DENIED: Probe[] = [
  { name: 'PATCH empresa', actor: 'managerX', method: 'PATCH', url: () => '/api/admin/companies', body: (i) => ({ id: i.company, tradeName: 'Gestor' }) },
  { name: 'PATCH colaborador', actor: 'managerX', method: 'PATCH', url: () => '/api/admin/employees', body: (i) => ({ id: i.empX, fullName: 'Gestor' }) },
  { name: 'DELETE feriado', actor: 'managerX', method: 'DELETE', url: () => '/api/admin/holidays', body: (i) => ({ id: i.holiday }) },
  { name: 'POST convite', actor: 'managerX', method: 'POST', url: () => '/api/invitations', body: (i) => ({ employeeId: i.eNew }) },
  { name: 'POST fechar espelho', actor: 'managerX', method: 'POST', url: () => '/api/timesheets/close', body: (i) => ({ employeeId: i.empX, referenceMonth: '2026-03' }) },
  { name: 'GET folha', actor: 'managerX', method: 'GET', url: (i) => `/api/payroll/export?companyId=${i.company}&month=2026-02&format=csv` },
  { name: 'GET AFD', actor: 'managerX', method: 'GET', url: (i) => `/api/fiscal/afd?companyId=${i.company}&start=2026-02-01&end=2026-02-28` },
  { name: 'GET AEJ', actor: 'managerX', method: 'GET', url: (i) => `/api/fiscal/aej?companyId=${i.company}&month=2026-02` },
  { name: 'POST totem', actor: 'managerX', method: 'POST', url: () => '/api/totem/devices', body: (i) => ({ branchId: i.branch, name: 'Gestor' }) },
  { name: 'PATCH revogar totem', actor: 'managerX', method: 'PATCH', url: () => '/api/totem/devices', body: (i) => ({ deviceId: i.device }) },
  { name: 'GET painel ao vivo', actor: 'empX', method: 'GET', url: () => '/api/panel/live-status' },
  { name: 'POST sobreaviso', actor: 'empX', method: 'POST', url: () => '/api/on-call', body: (i) => ({ companyId: i.company, employeeId: i.empX, startsAt: '2026-07-18T12:00:00Z', endsAt: '2026-07-18T13:00:00Z' }) },
  { name: 'POST aviso', actor: 'empX', method: 'POST', url: () => '/api/notices', body: () => ({ title: 'Aviso do colaborador', body: 'Não deve publicar' }) },
  { name: 'PATCH colaborador', actor: 'empX', method: 'PATCH', url: () => '/api/admin/employees', body: (i) => ({ id: i.empX, fullName: 'Colaborador' }) },
  { name: 'POST revisar o próprio ajuste', actor: 'empX', method: 'POST', url: (i) => `/api/adjustments/${i.adjustment}/review`, body: () => ({ decision: 'APPROVED' }) },
];

for (const probe of MANAGER_DENIED) {
  test(`papel em X: ${probe.actor} — ${probe.name} recusado sem efeito`, async () => {
    const before = await snapshotX();
    const res = await call(ctx[probe.actor].request, probe.method, probe.url(X), probe.body?.(X));
    log.push(`| ${probe.name} | ${probe.actor} | ${res.status} ${res.code ?? ''} | — |`);
    expect(res.status).toBe(403);
    expect(await snapshotX()).toEqual(before);
  });
}

test('colaborador: PDF de marcação de colega responde igual a ID inexistente', async () => {
  const req = ctx.empX.request;
  const colleague = await call(req, 'GET', `/api/pdf/punch/${X.punchX2}`);
  const ghost = await call(req, 'GET', `/api/pdf/punch/${randomUUID()}`);
  log.push(`| GET PDF de marcação de colega | empX | ${colleague.status} | ${ghost.status} |`);
  expect(colleague).toEqual(ghost);
});

const DIRECTORY_PAGES = ['/painel/cadastros', '/painel/relatorios', '/painel/fiscal', '/painel/fechamento', '/painel/totens', '/painel/auditoria'];
const PANEL_PAGES = ['/painel', '/painel/calendario', '/painel/aprovacoes', '/painel/ajustes', '/painel/ferias-sobreaviso', '/painel/avisos', ...DIRECTORY_PAGES];

test('páginas: colaborador não entra no painel', async () => {
  const failures: string[] = [];
  for (const path of PANEL_PAGES) {
    const res = await ctx.empX.request.get(path, { maxRedirects: 0 });
    const location = res.headers().location ?? '';
    if (!(res.status() >= 300 && res.status() < 400 && location.endsWith('/ponto'))) failures.push(`${path}: ${res.status()} ${location}`);
  }
  expect(failures).toEqual([]);
});

test('páginas: gestor não entra nas telas exclusivas de owner, admin e hr', async () => {
  const failures: string[] = [];
  for (const path of DIRECTORY_PAGES) {
    const res = await ctx.managerX.request.get(path, { maxRedirects: 0 });
    const location = res.headers().location ?? '';
    log.push(`| página ${path} | managerX | ${res.status()} ${location} | — |`);
    if (!(res.status() >= 300 && res.status() < 400 && location.endsWith('/painel'))) failures.push(`${path}: ${res.status()} ${location}`);
  }
  expect(failures).toEqual([]);
});

// ------------------------------------------------------------------------------------------
// 4. Controle positivo: o RH da própria organização é atendido.
// ------------------------------------------------------------------------------------------
test('controle: RH de X é atendido nas mesmas rotas', async () => {
  const req = ctx.hrX.request;
  expect((await call(req, 'PATCH', '/api/admin/employees', { id: X.empX, fullName: 'Colaborador empX' })).status).toBe(200);
  const pdf = await req.get(`/api/pdf/punch/${X.punch}`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  const payroll = await req.get(`/api/payroll/export?companyId=${X.company}&month=2026-02&format=csv`);
  expect(payroll.status()).toBe(200);
  for (const path of DIRECTORY_PAGES) {
    const res = await req.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(200);
  }
});
