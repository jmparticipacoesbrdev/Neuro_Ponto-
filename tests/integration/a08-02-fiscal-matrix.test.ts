import { withFiscalFixture, enrollFixture } from './fiscal-fixture';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@/domain/fiscal/common';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { exportCompanyAej } from '@/infrastructure/repositories/fiscal-repository';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';
import { getPayrollReport } from '@/infrastructure/repositories/payroll-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));
let sessionUser = { userId: '', organizationId: '' };
vi.mock('@/infrastructure/repositories/session-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/infrastructure/repositories/session-context')>()),
  getSessionContext: async () => ({
    userId: sessionUser.userId,
    email: 'hr@test.local',
    memberships: [],
    activeOrg: { organizationId: sessionUser.organizationId, role: 'hr' },
  }),
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

// A08-02: matriz fiscal com fechamentos reais. Virada de mês com jornada noturna e troca de
// fuso nos dois sentidos, dois fusos no mesmo arquivo, vários intervalos, inclusão manual com
// transferência de filial, marcação desconsiderada, dois vínculos com o mesmo CPF e entrega
// conferida contra o manifesto auditado.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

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

function unzip(archive: Buffer, name: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'np-a0802-'));
  try {
    writeFileSync(join(dir, 'a.zip'), archive);
    return execFileSync('unzip', ['-p', join(dir, 'a.zip'), name]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('A08-02 Integration — matriz fiscal do AEJ', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 400_000;
  let orgId = '';
  let companyId = '';
  let matrizId = '';
  let sulId = '';
  let hr: Authed;
  let manager: Authed;
  const ids: Record<'a' | 'b' | 'c' | 'd1' | 'd2', string> = { a: '', b: '', c: '', d1: '', d2: '' };
  const punchIds: Record<string, string> = {};
  let nsr = 0;

  async function punch(key: string, employeeId: string, branchId: string, at: string) {
    nsr = Number((await single<{ last_nsr: number }>(admin.from('company_nsr_counters').select('last_nsr').eq('company_id', companyId).single())).last_nsr) + 1;
    const row = await single<{ id: string }>(admin.from('time_punches').insert({
      organization_id: orgId, company_id: companyId, employee_id: employeeId, branch_id: branchId, nsr,
      punched_at: at, idempotency_key: randomUUID(), source: 'WEB', geofence_mode_applied: 'NONE',
      geofence_status: 'NOT_REQUIRED', integrity_hash: 'e'.repeat(64),
    }).select('id').single());
    await single(admin.from('company_nsr_counters').update({ last_nsr: nsr }).eq('company_id', companyId).select('company_id'));
    punchIds[key] = row.id;
  }

  async function close(employeeId: string, month: string) {
    serverClient = hr.client;
    const result = await buildEmployeeMonthClosure(orgId, employeeId, month);
    if (!result) throw new Error(`sem colaborador ${employeeId === ids.d1 ? 'd1' : employeeId}`);
    const args = verifiedClosureArgs({
      organizationId: orgId, companyId, employeeId, referenceMonth: month,
      snapshot: result.snapshotJson, totals: result.totalsJson,
    }, hr.userId, process.env.CLOSURE_HMAC_KEY ?? '');
    const { error } = await hr.client.rpc('close_monthly_timesheet', args);
    if (error) throw new Error(`close ${month}: ${error.message}`);
    return result;
  }

  async function adjust(params: Record<string, unknown>) {
    const req = await hr.client.rpc('request_punch_adjustment', params);
    if (req.error) throw new Error(req.error.message);
    const review = await manager.client.rpc('review_punch_adjustment', { p_adjustment_id: req.data.id, p_decision: 'APPROVED' });
    if (review.error) throw new Error(review.error.message);
    return req.data.id as string;
  }

  beforeAll(async () => {
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org A0802 ${tag}`, slug: `org-a0802-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa A0802 ${tag} Ltda`, trade_name: 'Empresa A0802', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    const branches = await single<{ id: string; name: string }[]>(admin.from('branches').insert([
      { organization_id: orgId, company_id: companyId, name: 'Matriz', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo' },
      { organization_id: orgId, company_id: companyId, name: 'Sul', geofence_mode: 'NONE', timezone: 'America/Campo_Grande' },
    ]).select('id, name'));
    matrizId = branches.find((b) => b.name === 'Matriz')!.id;
    sulId = branches.find((b) => b.name === 'Sul')!.id;
    const [night, day] = await single<{ id: string; name: string }[]>(admin.from('work_schedules').insert([
      { organization_id: orgId, name: '12x36 noturna', schedule_type: '12x36', daily_expected_minutes: 660, break_minutes: 60,
        entry_time: '19:00', exit_time: '07:00', config: { anchorDate: '2026-05-31', breakMode: 'TAKEN' } },
      { organization_id: orgId, name: '5x2 diurna', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
        entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] } },
    ]).select('id, name').order('name'));
    [hr, manager] = await Promise.all([authed(`hr-a0802-${tag}@test.local`), authed(`mgr-a0802-${tag}@test.local`)]);
    sessionUser = { userId: hr.userId, organizationId: orgId };
    await single(admin.from('organization_members').insert([
      { organization_id: orgId, user_id: hr.userId, role: 'hr' },
      { organization_id: orgId, user_id: manager.userId, role: 'manager' },
    ]).select('id'));
    const emp = (name: string, branch: string, schedule: string, cpf: string, extra: Record<string, unknown> = {}) => ({
      organization_id: orgId, company_id: companyId, branch_id: branch, work_schedule_id: schedule,
      full_name: name, cpf, admission_date: '2026-05-31', active: true, terminated_at: null,
      esocial_registration: null, ...extra,
    });
    const sameCpf = cpfFrom(seed + 4);
    const rows = await single<{ id: string; full_name: string }[]>(admin.from('employees').insert([
      emp('A Noturno SP-CG', matrizId, night!.id, cpfFrom(seed + 1)),
      emp('B Noturno CG-SP', sulId, night!.id, cpfFrom(seed + 2)),
      emp('C Transferido', sulId, day!.id, cpfFrom(seed + 3), { admission_date: '2026-06-01' }),
      emp('D Primeiro Vinculo', matrizId, day!.id, sameCpf, {
        admission_date: '2026-06-01', terminated_at: '2026-06-10', active: false, esocial_registration: 'MAT-D1',
      }),
      emp('D Segundo Vinculo', matrizId, day!.id, sameCpf, { admission_date: '2026-06-15', esocial_registration: 'MAT-D2' }),
    ]).select('id, full_name'));
    const byName = (prefix: string) => rows.find((r) => r.full_name.startsWith(prefix))!.id;
    ids.a = byName('A ');
    ids.b = byName('B ');
    ids.c = byName('C ');
    ids.d1 = byName('D Primeiro');
    ids.d2 = byName('D Segundo');

    // O responsável fiscal precisa de CPF: o RH é empregado de outra empresa da organização,
    // fora do AEJ desta.
    const holding = await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Holding A0802 ${tag} Ltda`, trade_name: 'Holding', cnpj: cnpjFrom(seed + 9),
    }).select('id').single());
    const holdingBranch = await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: holding.id, name: 'Sede Holding', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single());
    await single(admin.from('employees').insert({
      organization_id: orgId, company_id: holding.id, branch_id: holdingBranch.id, work_schedule_id: day!.id,
      user_id: hr.userId, full_name: 'RH A0802', cpf: cpfFrom(seed + 8), admission_date: '2025-01-02',
    }).select('id'));

    await enrollFixture(admin, orgId, companyId, hr.userId);
    nsr = Number((await single<{ last_nsr: number }>(admin.from('company_nsr_counters').select('last_nsr').eq('company_id', companyId).single())).last_nsr);

    // Jornada noturna 31/05 → 01/06. A entra em São Paulo, B em Campo Grande; os fusos das
    // filiais se invertem durante a jornada; as saídas ficam gravadas no novo fuso.
    await punch('aIn', ids.a, matrizId, '2026-05-31T22:00:00Z'); // 19:00 -0300
    await punch('bIn', ids.b, sulId, '2026-05-31T23:00:00Z'); // 19:00 -0400
    await single(hr.client.from('branches').update({ timezone: 'America/Campo_Grande' }).eq('id', matrizId).select('id'));
    await single(hr.client.from('branches').update({ timezone: 'America/Sao_Paulo' }).eq('id', sulId).select('id'));
    await punch('aOut', ids.a, matrizId, '2026-06-01T10:00:00Z'); // 06:00 -0400 (720 min reais)
    await punch('bOut', ids.b, sulId, '2026-06-01T10:00:00Z'); // 07:00 -0300 (660 min reais)

    // C na filial Sul (agora São Paulo): três pares, uma duplicidade e a saída esquecida.
    await punch('c1', ids.c, sulId, '2026-06-02T11:00:00Z'); // 08:00
    await punch('cDup', ids.c, sulId, '2026-06-02T11:01:00Z'); // 08:01 (duplicada)
    await punch('c2', ids.c, sulId, '2026-06-02T13:00:00Z'); // 10:00
    await punch('c3', ids.c, sulId, '2026-06-02T13:15:00Z'); // 10:15
    await punch('c4', ids.c, sulId, '2026-06-02T15:00:00Z'); // 12:00
    await punch('c5', ids.c, sulId, '2026-06-02T16:00:00Z'); // 13:00
    // C é transferido para a Matriz (Campo Grande) e trabalha lá em 03/06.
    await single(hr.client.from('employees').update({ branch_id: matrizId }).eq('id', ids.c).select('id'));
    for (const [key, at] of [['m1', '12:00'], ['m2', '16:00'], ['m3', '17:00'], ['m4', '21:00']] as const)
      await punch(key, ids.c, matrizId, `2026-06-03T${at}:00Z`);
  });

  it('escala sem horário de referência é recusada; a flexível exige horário de referência', async () => {
    const flex = { organization_id: orgId, name: 'Flexível', schedule_type: 'flexible', daily_expected_minutes: 480, break_minutes: 60 };
    const missing = await hr.client.from('work_schedules').insert(flex);
    expect(missing.error?.message).toContain('SCHEDULE_REFERENCE_HOURS_REQUIRED');
    const ok = await hr.client.from('work_schedules').insert({ ...flex, entry_time: '09:00', exit_time: '18:00' }).select('id').single();
    expect(ok.error).toBeNull();
    const cleared = await hr.client.from('work_schedules').update({ entry_time: null }).eq('id', ok.data!.id);
    expect(cleared.error?.message).toContain('SCHEDULE_REFERENCE_HOURS_REQUIRED');
    const renamed = await hr.client.from('work_schedules').update({ name: 'Flexível 2' }).eq('id', ok.data!.id);
    expect(renamed.error).toBeNull();
  });

  it('inclusão aprovada congela o fuso da batida mais próxima, não o da filial atual', async () => {
    await adjust({
      p_adjustment_type: 'DISREGARD_PUNCH', p_employee_id: ids.c, p_shift_date: '2026-06-02',
      p_target_punch_id: punchIds.cDup, p_reason: 'Marcação duplicada pelo colaborador',
    });
    const inclusionId = await adjust({
      p_adjustment_type: 'INCLUDE_PUNCH', p_employee_id: ids.c, p_shift_date: '2026-06-02',
      p_requested_punched_at: '2026-06-02T20:00:00Z', p_requested_punch_type: 'OUT',
      p_reason: 'Saída esquecida, confirmada pelo gestor',
    });
    const row = await single<{ time_zone: string | null }>(admin.from('punch_adjustments').select('time_zone').eq('id', inclusionId).single());
    expect(row.time_zone).toBe('America/Sao_Paulo');

    // O fuso não pode ser trocado depois (ajuste finalizado é imutável).
    const tamper = await admin.from('punch_adjustments').update({ time_zone: 'America/Manaus' }).eq('id', inclusionId);
    expect(tamper.error?.code).toBe('42501');
  });

  it('fecha maio e junho e emite AEJs: jornada da virada uma única vez, cada marcação no seu fuso', async () => {
    const mayA = await close(ids.a, '2026-05');
    const mayB = await close(ids.b, '2026-05');
    const may31 = (r: typeof mayA) => r.monthly.days.find((d) => d.shiftDate === '2026-05-31')!;
    expect(may31(mayA).pairs).toEqual([expect.objectContaining({ entryPunchId: punchIds.aIn, exitPunchId: punchIds.aOut, durationMinutes: 720 })]);
    expect(may31(mayB).pairs).toEqual([expect.objectContaining({ entryPunchId: punchIds.bIn, exitPunchId: punchIds.bOut, durationMinutes: 660 })]);

    const june: Record<string, Awaited<ReturnType<typeof close>>> = {};
    for (const key of ['a', 'b', 'c', 'd1', 'd2'] as const) june[key] = await close(ids[key], '2026-06');
    // Desligado em 10/06: junho fecha; julho é posterior ao desligamento e é recusado.
    await expect(close(ids.d1, '2026-07')).rejects.toThrow(/EMPLOYEE_INACTIVE/);
    const junePairIds = (key: 'a' | 'b') => june[key]!.monthly.days.flatMap((d) => d.pairs.flatMap((p) => [p.entryPunchId, p.exitPunchId]));
    expect(junePairIds('a')).toEqual([]);
    expect(junePairIds('b')).toEqual([]);
    expect(june.a!.totalsJson.workedClockMinutes).toBe(0);
    const june2 = june.c!.monthly.days.find((d) => d.shiftDate === '2026-06-02')!;
    expect(june2.pairs.map((p) => [p.entryMinute, p.exitMinute])).toEqual([[480, 600], [615, 720], [780, 1020]]);

    // Folha: a jornada da virada entra em maio e não reaparece em junho.
    serverClient = hr.client;
    const payMay = await getPayrollReport({ organizationId: orgId, companyId, referenceMonth: '2026-05', branchId: null });
    const payJune = await getPayrollReport({ organizationId: orgId, companyId, referenceMonth: '2026-06', branchId: null });
    const lineFor = (r: typeof payMay, id: string) => r!.lines.find((l) => l.employeeId === id)!;
    // Maio: só o plantão de 31/05 foi cumprido (os demais são falta); junho: nada cumprido.
    const may = lineFor(payMay, ids.a).metrics;
    const jun = lineFor(payJune, ids.a).metrics;
    // D5: admitido em 31/05, só o plantão desse dia é esperado em maio.
    expect(may.expectedMinutes).toBe(660);
    expect(may.deficitMinutes).toBe(0);
    expect(jun.deficitMinutes).toBe(jun.expectedMinutes);
    expect(mayA.totalsJson.workedClockMinutes).toBe(720);

    await withFiscalFixture(async (verify) => {
      const aej = async (month: string) => {
        const generated = await exportCompanyAej({ organizationId: orgId, companyId, userId: hr.userId, referenceMonth: month });
        return verify(generated!.archive, generated!.filename.replace('.zip', '.txt')).split('\r\n');
      };
      const mayRows = await aej('2026-05');
      const juneRows = await aej('2026-05'.replace('05', '06'));
      const vinculo = (rows: string[], cpf: string) => rows.find((r) => r.startsWith('03|') && r.includes(`|${cpf}|`))!.split('|')[1];
      const cpfs = await single<{ id: string; cpf: string }[]>(admin.from('employees').select('id, cpf').in('id', Object.values(ids)));
      const cpfOf = (id: string) => cpfs.find((c) => c.id === id)!.cpf;
      const marksOf = (rows: string[], id: string) => rows.filter((r) => r.startsWith(`05|${vinculo(rows, cpfOf(id))}|`));

      // Maio: as duas jornadas noturnas completas, com o fuso de cada batida.
      expect(marksOf(mayRows, ids.a)).toEqual([
        `05|${vinculo(mayRows, cpfOf(ids.a))}|2026-05-31T19:00:00-0300|1|E|1|O|H1|`,
        `05|${vinculo(mayRows, cpfOf(ids.a))}|2026-06-01T06:00:00-0400|1|S|1|O||`,
      ]);
      expect(marksOf(mayRows, ids.b)).toEqual([
        `05|${vinculo(mayRows, cpfOf(ids.b))}|2026-05-31T19:00:00-0400|1|E|1|O|H1|`,
        `05|${vinculo(mayRows, cpfOf(ids.b))}|2026-06-01T07:00:00-0300|1|S|1|O||`,
      ]);
      // 12x36 19h–07h com intervalo gozado: 660 + 60 de redução noturna.
      expect(mayRows).toContain('04|H1|720|1900|0700');

      // Junho: nenhuma marcação da virada reaparece.
      const juneMarks = juneRows.filter((r) => r.startsWith('05|'));
      for (const stamp of ['2026-06-01T06:00:00-0400', '2026-06-01T07:00:00-0300']) {
        expect(juneMarks.some((r) => r.includes(stamp))).toBe(false);
      }
      // C: três pares, desconsiderada, inclusão com fuso congelado e dois fusos no arquivo.
      const c = vinculo(juneRows, cpfOf(ids.c));
      const hDay = juneRows.find((r) => r.startsWith('04|') && r.includes('|480|0800|1700'))!.split('|')[1];
      expect(marksOf(juneRows, ids.c)).toEqual([
        `05|${c}|2026-06-02T08:00:00-0300|1|E|1|O|${hDay}|`,
        `05|${c}|2026-06-02T08:01:00-0300|1|D|0|O||Marcação duplicada pelo colaborador`,
        `05|${c}|2026-06-02T10:00:00-0300|1|S|1|O||`,
        `05|${c}|2026-06-02T10:15:00-0300|1|E|2|O||`,
        `05|${c}|2026-06-02T12:00:00-0300|1|S|2|O||`,
        `05|${c}|2026-06-02T13:00:00-0300|1|E|3|O||`,
        `05|${c}|2026-06-02T17:00:00-0300||S|3|I||Saída esquecida, confirmada pelo gestor`,
        `05|${c}|2026-06-03T08:00:00-0400|1|E|1|O|${hDay}|`,
        `05|${c}|2026-06-03T12:00:00-0400|1|S|1|O||`,
        `05|${c}|2026-06-03T13:00:00-0400|1|E|2|O||`,
        `05|${c}|2026-06-03T17:00:00-0400|1|S|2|O||`,
      ]);
      // Dois vínculos com o mesmo CPF: dois registros 03 e um 06 com a matrícula de cada um.
      const sameCpf = juneRows.filter((r) => r.startsWith('03|') && r.includes(`|${cpfOf(ids.d1)}|`)).map((r) => r.split('|')[1]);
      expect(sameCpf).toHaveLength(2);
      expect(juneRows.filter((r) => r.startsWith('06|')).sort()).toEqual(
        sameCpf.map((id) => `06|${id}|${juneRows.find((r) => r.startsWith(`03|${id}|`))!.endsWith('D Primeiro Vinculo') ? 'MAT-D1' : 'MAT-D2'}`).sort(),
      );
    });
  });

  it('entrega: os bytes baixados batem com o manifesto auditado e o cabeçalho', async () => {
    const { GET } = await import('@/app/api/fiscal/aej/route');
    serverClient = hr.client;
    await withFiscalFixture(async () => {
      const res = await GET(new Request(`http://localhost/api/fiscal/aej?companyId=${companyId}&month=2026-06`));
      expect(res.status).toBe(200);
      const archive = Buffer.from(await res.arrayBuffer());
      const filename = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')![1]!;
      const txtName = filename.replace('.zip', '.txt');
      const txt = unzip(archive, txtName);
      const p7s = unzip(archive, txtName + '.p7s');
      const log = await single<{ file_sha256: string; signature_sha256: string; record_count: number; filename: string; export_type: string }>(
        hr.client.from('fiscal_export_logs').select('file_sha256, signature_sha256, record_count, filename, export_type')
          .eq('id', res.headers.get('X-Fiscal-Audit-Id')!).single(),
      );
      expect(log.export_type).toBe('AEJ');
      expect(log.filename).toBe(txtName);
      expect(sha256(txt)).toBe(log.file_sha256);
      expect(res.headers.get('X-File-SHA256')).toBe(log.file_sha256);
      expect(sha256(p7s)).toBe(log.signature_sha256);
      const rows = txt.toString('latin1').split('\r\n');
      const marks = rows.filter((r) => r.startsWith('05|')).length;
      expect(log.record_count).toBe(marks);
      expect(rows.find((r) => r.startsWith('99|'))!.split('|')[5]).toBe(String(marks));
    });
  });
});
