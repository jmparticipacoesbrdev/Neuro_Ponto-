import { withFiscalFixture, enrollFixture } from './fiscal-fixture';
import { createHash, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatCentesimalHours, formatCpfMask } from '@/domain/payroll/payroll-export';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { exportCompanyAej, exportCompanyAfd } from '@/infrastructure/repositories/fiscal-repository';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';
import {
  createTotemDeviceForOrg,
  getLiveTotemQr,
  registerKioskPunch,
  registerPunchViaTotemQr,
  setEmployeeTotemPinForUser,
} from '@/infrastructure/repositories/totem-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));
let session = { userId: '', organizationId: '', role: 'hr' };
vi.mock('@/infrastructure/repositories/session-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/infrastructure/repositories/session-context')>()),
  getSessionContext: async () => ({
    userId: session.userId,
    email: 'a1001@test.local',
    memberships: [],
    activeOrg: { organizationId: session.organizationId, role: session.role },
  }),
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

// A10-01 (com A05-01): fluxo único de um colaborador desde o totem, por duas competências.
// As marcações são reais (QR e kiosk, com reenvio idempotente e transferência de filial nos
// dois sentidos). Como o totem grava a hora do servidor, o FIXTURE desloca cada marcação para
// a data do roteiro logo depois de criada, ainda como última da cadeia, recalculando o hash de
// integridade e o registro fiscal tipo 7 com as funções do próprio banco. Esse deslocamento
// existe só neste teste, no banco local, como preparação. Depois: ajustes, fechamento de
// outubro e novembro, espelho em PDF, folha, AFD e AEJ, conciliados entre si.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const db = new pg.Pool({ connectionString: DB_URL, max: 2 });
const PIN = '482915';

type Authed = { userId: string; client: SupabaseClient };

async function authed(email: string): Promise<Authed> {
  const password = 'TestPass123!';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error: signErr } = await client.auth.signInWithPassword({ email, password });
  if (signErr) throw new Error(signErr.message);
  return { userId: data.user.id, client };
}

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

/**
 * FIXTURE de tempo: move a marcação recém-criada para `iso`. Exige que ela seja a última da
 * cadeia fiscal da empresa e que o hash gravado confira com a função do banco antes da troca.
 */
async function shiftPunch(punchId: string, iso: string) {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const { rows: [p] } = await c.query<{ ok_hash: boolean; is_last: boolean; fiscal_rows: number }>(
      `SELECT tp.integrity_hash = public.compute_punch_integrity_hash(tp.organization_id, tp.company_id, tp.nsr,
                tp.employee_id, trim(e.cpf), tp.punched_at, tp.punch_type, tp.geofence_status) AS ok_hash,
              tp.nsr = (SELECT max(r.nsr) FROM public.rep_fiscal_records r WHERE r.company_id = tp.company_id AND r.kind = 7) AS is_last,
              (SELECT count(*)::int FROM public.rep_fiscal_records r WHERE r.punch_id = tp.id) AS fiscal_rows
         FROM public.time_punches tp JOIN public.employees e ON e.id = tp.employee_id WHERE tp.id = $1`,
      [punchId],
    );
    if (!p?.ok_hash || !p.is_last || p.fiscal_rows !== 1) throw new Error(`fixture de tempo: pré-condição falhou ${JSON.stringify(p)}`);
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query(
      `UPDATE public.time_punches tp
          SET punched_at = $2::timestamptz,
              integrity_hash = public.compute_punch_integrity_hash(tp.organization_id, tp.company_id, tp.nsr,
                tp.employee_id, trim(e.cpf), $2::timestamptz, tp.punch_type, tp.geofence_status)
         FROM public.employees e WHERE e.id = tp.employee_id AND tp.id = $1`,
      [punchId, iso],
    );
    await c.query('DELETE FROM public.rep_fiscal_records WHERE punch_id = $1', [punchId]);
    await c.query('SELECT np_fiscal.capture(tp, false) FROM public.time_punches tp WHERE tp.id = $1', [punchId]);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}

describe('A10-01 Integration — fluxo único desde o totem, duas competências', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 100_000;
  let orgId = '';
  let companyId = '';
  let sp = '';
  let cg = '';
  let employeeId = '';
  let employeeCpf = '';
  let hr: Authed;
  let emp: Authed;
  const devices: Record<'spA' | 'spB' | 'cgA', { id: string; key: string }> = {
    spA: { id: '', key: '' }, spB: { id: '', key: '' }, cgA: { id: '', key: '' },
  };
  /** Marcações do roteiro, na ordem do NSR. */
  const P: Record<string, { id: string; nsr: number; at: string }> = {};
  const replays: Record<string, unknown> = {};

  const asHr = () => { serverClient = hr.client; session = { userId: hr.userId, organizationId: orgId, role: 'hr' }; };

  async function qr(name: string, device: keyof typeof devices, at: string, punchType: 'IN' | 'OUT') {
    const live = await getLiveTotemQr(devices[device].key);
    const idempotencyKey = randomUUID();
    const receipt = await registerPunchViaTotemQr(emp.client, {
      organizationId: orgId, userId: emp.userId, deviceId: live.deviceId, totpCode: live.code, idempotencyKey, punchType,
    }) as { id: string; nsr: number };
    await shiftPunch(receipt.id, at);
    P[name] = { id: receipt.id, nsr: Number(receipt.nsr), at };
    return { idempotencyKey, deviceId: live.deviceId, code: live.code };
  }

  async function kiosk(name: string, device: keyof typeof devices, at: string, punchType: 'IN' | 'OUT') {
    const idempotencyKey = randomUUID();
    const receipt = await registerKioskPunch({ rawDeviceKey: devices[device].key, cpf: employeeCpf, pin: PIN, idempotencyKey, punchType }) as {
      id: string; nsr: number;
    };
    await shiftPunch(receipt.id, at);
    P[name] = { id: receipt.id, nsr: Number(receipt.nsr), at };
    return idempotencyKey;
  }

  async function transfer(branchId: string) {
    await single(hr.client.from('employees').update({ branch_id: branchId }).eq('id', employeeId).select('id'));
  }

  async function close(month: string) {
    asHr();
    const result = await buildEmployeeMonthClosure(orgId, employeeId, month);
    if (!result) throw new Error('sem colaborador');
    const args = verifiedClosureArgs({
      organizationId: orgId, companyId, employeeId, referenceMonth: month,
      snapshot: result.snapshotJson, totals: result.totalsJson,
    }, hr.userId, process.env.CLOSURE_HMAC_KEY ?? '');
    const { error } = await hr.client.rpc('close_monthly_timesheet', args);
    if (error) throw new Error(`close ${month}: ${error.message}`);
    return result;
  }

  const closures: Record<string, Awaited<ReturnType<typeof close>>> = {};

  beforeAll(async () => {
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org A1001 ${tag}`, slug: `org-a1001-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa A1001 ${tag} Ltda`, trade_name: 'Empresa A1001', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    const branches = await single<{ id: string; name: string }[]>(admin.from('branches').insert([
      { organization_id: orgId, company_id: companyId, name: 'Matriz SP', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo' },
      { organization_id: orgId, company_id: companyId, name: 'Filial CG', geofence_mode: 'NONE', timezone: 'America/Campo_Grande' },
    ]).select('id, name'));
    sp = branches.find((b) => b.name === 'Matriz SP')!.id;
    cg = branches.find((b) => b.name === 'Filial CG')!.id;
    const schedule = await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 diurna', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
    }).select('id').single());
    [hr, emp] = await Promise.all([authed(`hr-a1001-${tag}@test.local`), authed(`emp-a1001-${tag}@test.local`)]);
    await single(admin.from('organization_members').insert([
      { organization_id: orgId, user_id: hr.userId, role: 'hr' },
      { organization_id: orgId, user_id: emp.userId, role: 'employee' },
    ]).select('id'));
    employeeCpf = cpfFrom(seed + 1);
    employeeId = (await single<{ id: string }>(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: sp, work_schedule_id: schedule.id, user_id: emp.userId,
      full_name: `Colaborador Fluxo ${tag}`, cpf: employeeCpf, admission_date: '2025-01-02',
    }).select('id').single())).id;

    // Responsável fiscal com CPF, empregado de outra empresa da organização (fora do AEJ).
    const holding = await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Holding A1001 ${tag} Ltda`, trade_name: 'Holding', cnpj: cnpjFrom(seed + 9),
    }).select('id').single());
    const holdingBranch = await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: holding.id, name: 'Sede Holding', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single());
    await single(admin.from('employees').insert({
      organization_id: orgId, company_id: holding.id, branch_id: holdingBranch.id, work_schedule_id: schedule.id,
      user_id: hr.userId, full_name: 'RH A1001', cpf: cpfFrom(seed + 8), admission_date: '2025-01-02',
    }).select('id'));
    await enrollFixture(admin, orgId, companyId, hr.userId);

    // Totens criados e PIN definido pelo RH, pelos mesmos repositórios das rotas.
    for (const [key, branchId] of [['spA', sp], ['spB', sp], ['cgA', cg]] as const) {
      const created = await createTotemDeviceForOrg(hr.client, { branchId, name: `Totem ${key} ${tag}`, totpStepSeconds: 30 });
      devices[key] = { id: created.device.id, key: created.deviceKey };
    }
    await setEmployeeTotemPinForUser(hr.client, { organizationId: orgId, employeeId, pin: PIN });

    // Outubro, Matriz SP (-03:00).
    await qr('oct29In', 'spA', '2026-10-29T11:00:00Z', 'IN'); // 08:00
    const oct29OutKey = await kiosk('oct29Out', 'spA', '2026-10-29T20:00:00Z', 'OUT'); // 17:00
    replays.kioskResend = await registerKioskPunch({
      rawDeviceKey: devices.spA.key, cpf: employeeCpf, pin: PIN, idempotencyKey: oct29OutKey, punchType: 'OUT',
    });
    await kiosk('oct30In', 'spB', '2026-10-30T11:00:00Z', 'IN'); // 08:00, saída esquecida
    // Plantão extra que atravessa a virada: 31/10 22:00 → 01/11 04:00 (SP).
    await kiosk('oct31In', 'spA', '2026-11-01T01:00:00Z', 'IN');
    await kiosk('nov01Out', 'spA', '2026-11-01T07:00:00Z', 'OUT');

    // Transferência para Campo Grande (-04:00).
    await transfer(cg);
    const nov03 = await qr('nov03In', 'cgA', '2026-11-03T12:00:00Z', 'IN'); // 08:00
    replays.qrResend = await registerPunchViaTotemQr(emp.client, {
      organizationId: orgId, userId: emp.userId, deviceId: nov03.deviceId, totpCode: nov03.code, idempotencyKey: nov03.idempotencyKey, punchType: 'IN',
    });
    replays.qrReuse = await registerPunchViaTotemQr(emp.client, {
      organizationId: orgId, userId: emp.userId, deviceId: nov03.deviceId, totpCode: nov03.code, idempotencyKey: randomUUID(), punchType: 'IN',
    }).catch((e: { code?: string }) => e.code);
    await kiosk('nov03Dup', 'cgA', '2026-11-03T12:01:00Z', 'IN'); // 08:01, duplicada
    await kiosk('nov03Out', 'cgA', '2026-11-03T21:00:00Z', 'OUT'); // 17:00

    // Volta para São Paulo.
    await transfer(sp);
    await qr('nov04In', 'spB', '2026-11-04T11:00:00Z', 'IN'); // 08:00
    await kiosk('nov04Out', 'spB', '2026-11-04T20:00:00Z', 'OUT'); // 17:00

    // Ajustes pedidos pelo colaborador e aprovados pelo RH.
    const request = async (params: Record<string, unknown>) => {
      const req = await emp.client.rpc('request_punch_adjustment', params);
      if (req.error) throw new Error(req.error.message);
      const review = await hr.client.rpc('review_punch_adjustment', { p_adjustment_id: req.data.id, p_decision: 'APPROVED' });
      if (review.error) throw new Error(review.error.message);
    };
    await request({
      p_adjustment_type: 'INCLUDE_PUNCH', p_employee_id: employeeId, p_shift_date: '2026-10-30',
      p_requested_punched_at: '2026-10-30T20:00:00Z', p_requested_punch_type: 'OUT', p_reason: 'Saída esquecida no totem',
    });
    await request({
      p_adjustment_type: 'DISREGARD_PUNCH', p_employee_id: employeeId, p_shift_date: '2026-11-03',
      p_target_punch_id: P.nov03Dup!.id, p_reason: 'Entrada duplicada no kiosk',
    });

    closures.oct = await close('2026-10');
    closures.nov = await close('2026-11');
  }, 120_000);

  afterAll(() => db.end());

  it('totem: reenvio com a mesma chave devolve o mesmo NSR e QR reutilizado é recusado', async () => {
    expect(Number((replays.kioskResend as { nsr: number }).nsr)).toBe(P.oct29Out!.nsr);
    expect(Number((replays.qrResend as { nsr: number }).nsr)).toBe(P.nov03In!.nsr);
    expect(replays.qrReuse).toBe('TOTP_REPLAYED');
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.time_punches WHERE employee_id = $1', [employeeId]);
    expect(rows[0]!.n).toBe(Object.keys(P).length);
    const nsrs = Object.values(P).map((p) => p.nsr);
    expect(nsrs).toEqual([...nsrs].sort((a, b) => a - b));
  });

  it('marcações deslocadas: hash e cadeia fiscal conferem com as funções do banco', async () => {
    const { rows } = await db.query<{ ok: boolean; zone: string; nsr: string }>(
      `SELECT tp.integrity_hash = public.compute_punch_integrity_hash(tp.organization_id, tp.company_id, tp.nsr,
                tp.employee_id, trim(e.cpf), tp.punched_at, tp.punch_type, tp.geofence_status) AS ok,
              r.zone, tp.nsr::text
         FROM public.time_punches tp
         JOIN public.employees e ON e.id = tp.employee_id
         JOIN public.rep_fiscal_records r ON r.punch_id = tp.id AND r.kind = 7
        WHERE tp.employee_id = $1 ORDER BY tp.nsr`,
      [employeeId],
    );
    expect(rows.every((r) => r.ok)).toBe(true);
    const zoneOf = Object.fromEntries(rows.map((r) => [Number(r.nsr), r.zone]));
    expect(['oct29In', 'oct29Out', 'oct30In', 'oct31In', 'nov01Out', 'nov04In', 'nov04Out'].map((k) => zoneOf[P[k]!.nsr]))
      .toEqual(Array(7).fill('America/Sao_Paulo'));
    expect(['nov03In', 'nov03Dup', 'nov03Out'].map((k) => zoneOf[P[k]!.nsr])).toEqual(Array(3).fill('America/Campo_Grande'));
  });

  it('fechamento: cada par na sua competência, a virada só em outubro, duplicada fora', () => {
    const pairsOf = (r: (typeof closures)['oct']) =>
      Object.fromEntries(r!.monthly.days.filter((d) => d.pairs.length).map((d) => [d.shiftDate, d.pairs.map((p) => [p.entryMinute, p.exitMinute])]));
    expect(pairsOf(closures.oct!)).toEqual({
      '2026-10-29': [[480, 1020]],
      '2026-10-30': [[480, 1020]],
      '2026-10-31': [[1320, 1680]],
    });
    expect(pairsOf(closures.nov!)).toEqual({
      '2026-11-03': [[480, 1020]],
      '2026-11-04': [[480, 1020]],
    });
    const idsOf = (r: (typeof closures)['oct']) => r!.monthly.days.flatMap((d) => d.pairs.flatMap((p) => [p.entryPunchId, p.exitPunchId]));
    expect(idsOf(closures.nov!)).not.toContain(P.nov01Out!.id);
    expect(idsOf(closures.nov!)).not.toContain(P.nov03Dup!.id);
    expect(closures.oct!.totalsJson.workedClockMinutes).toBe(540 * 2 + 360);
    expect(closures.nov!.totalsJson.workedClockMinutes).toBe(540 * 2);
  });

  it('AFD do período: cada marcação real uma vez, com NSR e fuso da filial; nenhum reenvio', async () => {
    await withFiscalFixture(async (verify) => {
      const generated = await exportCompanyAfd({
        organizationId: orgId, companyId, userId: hr.userId, periodStart: '2026-10-01', periodEnd: '2026-11-30',
      });
      const rows = verify(generated!.archive, generated!.filename.replace('.zip', '.txt')).split('\r\n');
      const marks = rows.filter((r) => r.slice(9, 10) === '7' && r.includes(employeeCpf));
      const expected = Object.entries(P).map(([, p]) => p);
      expect(marks.map((r) => Number(r.slice(0, 9)))).toEqual(expected.map((p) => p.nsr));
      const stamp = (r: string) => r.slice(10, 34);
      expect(marks.map(stamp)).toEqual([
        '2026-10-29T08:00:00-0300', '2026-10-29T17:00:00-0300', '2026-10-30T08:00:00-0300',
        '2026-10-31T22:00:00-0300', '2026-11-01T04:00:00-0300',
        '2026-11-03T08:00:00-0400', '2026-11-03T08:01:00-0400', '2026-11-03T17:00:00-0400',
        '2026-11-04T08:00:00-0300', '2026-11-04T17:00:00-0300',
      ]);
    });
  });

  it('AEJ de outubro e novembro: virada uma vez, inclusão e desconsideração marcadas, fusos corretos', async () => {
    asHr();
    await withFiscalFixture(async (verify) => {
      const aej = async (month: string) => {
        const generated = await exportCompanyAej({ organizationId: orgId, companyId, userId: hr.userId, referenceMonth: month });
        return verify(generated!.archive, generated!.filename.replace('.zip', '.txt')).split('\r\n');
      };
      const marks = (rows: string[]) => {
        const vinculo = rows.find((r) => r.startsWith('03|') && r.includes(`|${employeeCpf}|`))!.split('|')[1];
        return rows.filter((r) => r.startsWith(`05|${vinculo}|`)).map((r) => r.split('|').slice(2, 7).join('|'));
      };
      expect(marks(await aej('2026-10'))).toEqual([
        '2026-10-29T08:00:00-0300|1|E|1|O',
        '2026-10-29T17:00:00-0300|1|S|1|O',
        '2026-10-30T08:00:00-0300|1|E|1|O',
        '2026-10-30T17:00:00-0300||S|1|I',
        '2026-10-31T22:00:00-0300|1|E|1|O',
        '2026-11-01T04:00:00-0300|1|S|1|O',
      ]);
      expect(marks(await aej('2026-11'))).toEqual([
        '2026-11-03T08:00:00-0400|1|E|1|O',
        '2026-11-03T08:01:00-0400|1|D|0|O',
        '2026-11-03T17:00:00-0400|1|S|1|O',
        '2026-11-04T08:00:00-0300|1|E|1|O',
        '2026-11-04T17:00:00-0300|1|S|1|O',
      ]);
    });
  });

  it('espelho em PDF e folha CSV/XLSX das duas competências, com auditoria dos bytes', async () => {
    asHr();
    const { GET: timesheetPdf } = await import('@/app/api/pdf/timesheet/[id]/route');
    const { GET: payroll } = await import('@/app/api/payroll/export/route');
    for (const month of ['2026-10', '2026-11']) {
      const ts = await single<{ id: string; totals_json: Record<string, number> }>(
        hr.client.from('monthly_timesheets').select('id, totals_json').eq('employee_id', employeeId).eq('reference_month', month).single(),
      );
      const pdf = await timesheetPdf(new Request(`http://localhost/api/pdf/timesheet/${ts.id}`), { params: Promise.resolve({ id: ts.id }) });
      expect(pdf.status, `PDF ${month}`).toBe(200);
      expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString('latin1')).toBe('%PDF-');

      for (const format of ['csv', 'xlsx'] as const) {
        const res = await payroll(new Request(`http://localhost/api/payroll/export?companyId=${companyId}&month=${month}&format=${format}`));
        expect(res.status, `${format} ${month}`).toBe(200);
        const body = Buffer.from(await res.arrayBuffer());
        const sha = createHash('sha256').update(body).digest('hex');
        expect(res.headers.get('x-payroll-sha256')).toBe(sha);
        const { rows } = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.security_audit_events
            WHERE organization_id = $1 AND event_type = 'PAYROLL_EXPORTED' AND metadata->>'file_sha256' = $2`,
          [orgId, sha],
        );
        expect(rows[0]!.n, `auditoria ${format} ${month}`).toBeGreaterThanOrEqual(1);
        if (format === 'csv') {
          const csvRows = body.toString('utf8').replace(/^\uFEFF/, '').split('\r\n');
          const line = csvRows.find((l) => l.includes(formatCpfMask(employeeCpf)));
          expect(line, `linha do colaborador ${month}`).toBeDefined();
          // As verbas do CSV vêm do espelho fechado: mesmos minutos, em horas centesimais.
          const cols = csvRows[0]!.split(';');
          const cell = (code: string) => line!.split(';')[cols.indexOf(code)];
          const t = ts.totals_json as unknown as Record<string, number>;
          expect({
            HE100: cell('HE100'), ADN: cell('ADN'), RHN: cell('RHN'), FALTA: cell('FALTA'), BH_SALDO: cell('BH_SALDO'),
          }, `verbas ${month}`).toEqual({
            HE100: formatCentesimalHours(t.payrollOvertime100Minutes!),
            ADN: formatCentesimalHours(t.nightClockMinutes! + t.nightExtensionMinutes!),
            RHN: formatCentesimalHours(t.nightReductionMinutes!),
            FALTA: formatCentesimalHours(t.payrollDeficitMinutes!),
            BH_SALDO: formatCentesimalHours(t.closingBankBalanceMinutes!),
          });
        }
      }
    }
  });
});
