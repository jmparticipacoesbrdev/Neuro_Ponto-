import { withFiscalFixture, enrollFixture } from './fiscal-fixture';
import { exportCompanyAej } from '@/infrastructure/repositories/fiscal-repository';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyTimesheetSignatureHash } from '@/domain/timesheet/timesheet-hash';

import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';

let serverClient: SupabaseClient;
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => serverClient,
}));

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function createAuthedClient(
  email: string,
  password: string,
): Promise<{
  userId: string;
  client: SupabaseClient;
}> {
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (createErr || !created.user) {
    throw new Error(`createUser failed for ${email}: ${createErr?.message}`);
  }

  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) {
    throw new Error(`signIn failed for ${email}: ${signInErr.message}`);
  }

  return { userId: created.user.id, client };
}

function makeValidCpf(seed: number): string {
  const base = String(100_000_000 + (seed % 899_999_999)).padStart(9, '0');
  const digits = Array.from(base, Number);

  let sum1 = 0;
  for (let i = 0; i < 9; i++) sum1 += digits[i]! * (10 - i);
  const r1 = (sum1 * 10) % 11;
  digits.push(r1 === 10 ? 0 : r1);

  let sum2 = 0;
  for (let i = 0; i < 10; i++) sum2 += digits[i]! * (11 - i);
  const r2 = (sum2 * 10) % 11;
  digits.push(r2 === 10 ? 0 : r2);

  return digits.join('');
}

function makeValidCnpj(seed: number): string {
  const root = String(10_000_000 + (seed % 89_999_999)).padStart(8, '0');
  const digits = Array.from(`${root}0001`, Number);
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

  const r1 = digits.reduce((acc, d, i) => acc + d * w1[i]!, 0) % 11;
  digits.push(r1 < 2 ? 0 : 11 - r1);

  const r2 = digits.reduce((acc, d, i) => acc + d * w2[i]!, 0) % 11;
  digits.push(r2 < 2 ? 0 : 11 - r2);

  return digits.join('');
}

describe('Fase 2B Integration — Feriados, Fechamento Mensal, Ledger Append-Only e Assinatura SHA-256', () => {
  const runTag = randomUUID().slice(0, 8);
  const seedBase = Math.floor(Math.random() * 200_000) + 700_000;

  let orgId: string;
  let companyId: string;
  let branchId: string;
  let scheduleId: string;
  let hr: { userId: string; client: SupabaseClient };
  let emp: { userId: string; client: SupabaseClient; employeeId: string; cpf: string };

  beforeAll(async () => {
    const { data: org, error: oErr } = await admin
      .from('organizations')
      .insert({ name: `Org 2B ${runTag}`, slug: `org-2b-${runTag}` })
      .select('id')
      .single();
    if (oErr || !org) throw new Error(oErr?.message);
    orgId = org.id;

    const { data: comp, error: cErr } = await admin
      .from('companies')
      .insert({
        organization_id: orgId,
        legal_name: `Empresa 2B ${runTag} Ltda`,
        trade_name: 'Empresa 2B',
        cnpj: makeValidCnpj(seedBase + 1),
        time_bank_policy: 'BANK_6M',
      })
      .select('id')
      .single();
    if (cErr || !comp) throw new Error(cErr?.message);
    companyId = comp.id;

    const { data: branch, error: bErr } = await admin
      .from('branches')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        name: 'Matriz 2B',
        geofence_mode: 'NONE',
      })
      .select('id')
      .single();
    if (bErr || !branch) throw new Error(bErr?.message);
    branchId = branch.id;

    const { data: sched, error: sErr } = await admin
      .from('work_schedules')
      .insert({
        organization_id: orgId,
        name: '5x2 2B',
        schedule_type: '5x2',
        daily_expected_minutes: 480,
        break_minutes: 60,
        entry_time: '08:00:00',
        exit_time: '17:00:00',
      })
      .select('id')
      .single();
    if (sErr || !sched) throw new Error(sErr?.message);
    scheduleId = sched.id;

    hr = await createAuthedClient(`hr-2b-${runTag}@test.local`, 'TestPass123!');
    const uEmp = await createAuthedClient(`emp-2b-${runTag}@test.local`, 'TestPass123!');

    await admin.from('organization_members').insert([
      { organization_id: orgId, user_id: hr.userId, role: 'hr' },
      { organization_id: orgId, user_id: uEmp.userId, role: 'employee' },
    ]);

    const cpf = makeValidCpf(seedBase + 20);
    const { data: empRow, error: eErr } = await admin
      .from('employees')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        branch_id: branchId,
        work_schedule_id: scheduleId,
        user_id: uEmp.userId,
        full_name: 'Colaborador 2B',
        cpf,
        admission_date: '2026-01-10',
      })
      .select('id')
      .single();
    if (eErr || !empRow) throw new Error(eErr?.message);
    emp = { ...uEmp, employeeId: empRow.id, cpf };
  });

  it('enforces holidays RLS (HR manages, employee reads only)', async () => {
    const { data: holiday, error: insErr } = await hr.client
      .from('holidays')
      .insert({
        organization_id: orgId,
        holiday_date: '2026-12-25',
        name: 'Natal',
      })
      .select('id')
      .single();
    expect(insErr).toBeNull();
    expect(holiday?.id).toBeTruthy();

    const { data: empVisible } = await emp.client.from('holidays').select('name');
    expect(empVisible?.map((h) => h.name)).toEqual(['Natal']);

    const { error: empInsertErr } = await emp.client.from('holidays').insert({
      organization_id: orgId,
      holiday_date: '2026-12-26',
      name: 'Feriado Invalido',
    });
    expect(empInsertErr).not.toBeNull();
  });

  async function prepare(month = '2026-11') {
    serverClient = hr.client;
    const result = await buildEmployeeMonthClosure(orgId, emp.employeeId, month);
    if (!result) throw new Error('Missing employee');
    const input = {
      organizationId: orgId,
      companyId,
      employeeId: emp.employeeId,
      referenceMonth: month,
      snapshot: result.snapshotJson,
      totals: result.totalsJson,
    };
    return verifiedClosureArgs(input, hr.userId, process.env.CLOSURE_HMAC_KEY ?? '');
  }

  it('rejects future closures, tampering and stale input', async () => {
    const future = await prepare('2099-01');
    const { error } = await hr.client.rpc('close_monthly_timesheet', future);
    expect(error?.message).toContain('PERIOD_OPEN');
    const args = await prepare();
    for (const change of [
      { p_snapshot: '{}' },
      { p_totals: '{}' },
      { p_timesheet_hash: 'a'.repeat(64) },
      { p_proof: null },
      { p_reference_month: '2026-10' },
    ]) {
      const attempt = await hr.client.rpc('close_monthly_timesheet', { ...args, ...change });
      expect(attempt.error?.message).toContain('INVALID_CLOSURE_PROOF');
    }
    const unauthorized = await emp.client.rpc('close_monthly_timesheet', args);
    expect(unauthorized.error?.code).toBe('42501');
    const sharedChange = await hr.client.from('holidays').insert({
      organization_id: orgId,
      holiday_date: '2026-11-16',
      name: 'Feriado de teste',
    });
    expect(sharedChange.error).toBeNull();
    const oldCalendar = await hr.client.rpc('close_monthly_timesheet', args);
    expect(oldCalendar.error?.message).toContain('STALE_CLOSURE');
    const beforeShift = await prepare();
    const shift = await hr.client.from('on_call_shifts').insert({
      organization_id: orgId,
      company_id: companyId,
      employee_id: emp.employeeId,
      created_by_user_id: hr.userId,
      starts_at: '2026-11-10T18:00:00-03:00',
      ends_at: '2026-11-10T21:00:00-03:00',
    });
    expect(shift.error).toBeNull();
    const stale = await hr.client.rpc('close_monthly_timesheet', beforeShift);
    expect(stale.error?.message).toContain('STALE_CLOSURE');
  });

  it('serializes a racing adjustment and closure', async () => {
    const args = await prepare('2026-09');
    const [close, adjust] = await Promise.all([
      hr.client.rpc('close_monthly_timesheet', args),
      emp.client.rpc('request_punch_adjustment', {
        p_adjustment_type: 'EXCUSED_ABSENCE',
        p_shift_date: '2026-09-10',
        p_reason: 'Teste de fechamento simultaneo',
        p_absence_category: 'OTHER',
      }),
    ]);
    if (close.error) {
      expect(close.error.message).toMatch(/STALE_CLOSURE|PENDING_ADJUSTMENTS_EXIST/);
      expect(adjust.error).toBeNull();
    } else {
      expect(adjust.error?.message).toContain('PERIOD_CLOSED');
    }
  });

  it('blocks closing with PENDING adjustments, closes atomically with FIFO ledger, blocks PERIOD_CLOSED adjustments and enforces immutability + CPF signature parity', async () => {
    // 1. Abrir ajuste PENDING em 2026-11-10
    const { data: pendingAdj, error: reqErr } = await emp.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'EXCUSED_ABSENCE',
      p_shift_date: '2026-11-10',
      p_reason: 'Atestado medico de consulta em novembro',
      p_absence_category: 'MEDICAL_CERTIFICATE',
    });
    expect(reqErr).toBeNull();

    const fiscalActor = await admin.from('employees').insert({
      organization_id: orgId,
      company_id: companyId,
      branch_id: branchId,
      work_schedule_id: scheduleId,
      user_id: hr.userId,
      full_name: 'Operador fiscal',
      cpf: makeValidCpf(seedBase + 42),
      admission_date: '2026-12-01',
    });
    expect(fiscalActor.error).toBeNull();
    await enrollFixture(admin, orgId, companyId, hr.userId);
    // 501 pairs from a rest day. More than one PostgREST response.
    const marks = Array.from({ length: 1002 }, (_, i) => ({
      organization_id: orgId,
      company_id: companyId,
      employee_id: emp.employeeId,
      branch_id: branchId,
      nsr: i + 4,
      punched_at: new Date(Date.parse('2026-11-01T07:00:00Z') + i * 60000).toISOString(),
      idempotency_key: randomUUID(),
      source: 'WEB',
      geofence_mode_applied: 'NONE',
      geofence_status: 'NOT_REQUIRED',
      integrity_hash: 'a'.repeat(64),
    }));
    expect((await admin.from('time_punches').insert(marks)).error).toBeNull();
    // Bulk fixture bypasses register_punch, synchronize its counter before further events.
    expect(
      (
        await admin
          .from('company_nsr_counters')
          .update({ last_nsr: 1005 })
          .eq('company_id', companyId)
      ).error,
    ).toBeNull();
    const pending = await prepare();
    const { error: blockedCloseErr } = await hr.client.rpc('close_monthly_timesheet', pending);
    expect(blockedCloseErr?.message).toContain('PENDING_ADJUSTMENTS_EXIST');

    // 3. Aprovar o ajuste pendente e fechar o mes atomicamente com lancamentos no ledger
    const { error: revErr } = await hr.client.rpc('review_punch_adjustment', {
      p_adjustment_id: pendingAdj.id,
      p_decision: 'APPROVED',
    });
    expect(revErr).toBeNull();

    const stale = await hr.client.rpc('close_monthly_timesheet', pending);
    expect(stale.error?.message).toContain('STALE_CLOSURE');
    const args = await prepare();
    const snapshot = JSON.parse(args.p_snapshot);
    const totals = JSON.parse(args.p_totals);
    expect(totals.standbyEquivalentPayMinutes).toBe(60);
    const sign = (snapshotOverride: object, totalsOverride: object) =>
      verifiedClosureArgs(
        {
          organizationId: orgId,
          companyId,
          employeeId: emp.employeeId,
          referenceMonth: '2026-11',
          snapshot: { ...snapshot, ...snapshotOverride },
          totals: { ...totals, ...totalsOverride },
        },
        hr.userId,
        process.env.CLOSURE_HMAC_KEY!,
      );
    for (const [invalid, code] of [
      [sign({ bankEntries: [] }, {}), 'INVALID_LEDGER'],
      [sign({}, { workedClockMinutes: 999 }), 'INVALID_TOTALS'],
      [sign({ days: [] }, {}), 'INVALID_SNAPSHOT'],
      [sign({}, { standbyMinutes: 999 }), 'INVALID_LEDGER'],
    ] as const) {
      const denied = await hr.client.rpc('close_monthly_timesheet', invalid);
      expect(denied.error?.message).toContain(code);
    }
    const { data: closed, error: closeErr } = await hr.client.rpc('close_monthly_timesheet', args);
    expect(closeErr).toBeNull();
    expect(closed.status).toBe('CLOSED');
    expect(closed.timesheet_hash).toBe(args.p_timesheet_hash);
    expect(closed.bank_entries_inserted).toBe(snapshot.bankEntries.length);

    const ledger = await hr.client
      .from('time_bank_entries')
      .select('entry_type,minutes,expires_at,note')
      .eq('timesheet_id', closed.id);
    expect(ledger.error).toBeNull();
    expect(ledger.data).toHaveLength(snapshot.bankEntries.length);
    expect(ledger.data).toEqual(expect.arrayContaining(snapshot.bankEntries));
    const stored = await hr.client
      .from('monthly_timesheets')
      .select('snapshot_json,totals_json')
      .eq('id', closed.id)
      .single();
    expect(stored.data).toEqual({ snapshot_json: snapshot, totals_json: totals });

    await withFiscalFixture(async (verify) => {
      const generated = await exportCompanyAej({
        organizationId: orgId,
        companyId,
        userId: hr.userId,
        referenceMonth: '2026-11',
      });
      expect(generated).toBeTruthy();
      const text = verify(generated!.archive, generated!.filename.replace('.zip', '.txt'));
      expect(text.split('\r\n').filter((row) => row.startsWith('05|'))).toHaveLength(1002);
      expect(text).toContain('|S|501|O||');
      expect(text).toContain('|002\r\n');
      expect(text).toContain('07|1|3|2026-11-30|');
      expect(text).not.toContain('2026-11-10||');
    });

    const { error: retroactiveError } = await hr.client.rpc(
      'close_monthly_timesheet',
      await prepare('2026-10'),
    );
    expect(retroactiveError?.message).toContain('LATER_PERIOD_CLOSED');

    // 4. Trava PERIOD_CLOSED: novo ajuste dentro de 2026-11 e bloqueado com 42501!
    const { error: closedPeriodErr } = await emp.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'EXCUSED_ABSENCE',
      p_shift_date: '2026-11-20',
      p_reason: 'Tentando abrir ajuste retroativo em periodo fechado',
      p_absence_category: 'OTHER',
    });
    expect(closedPeriodErr?.code).toBe('42501');
    expect(closedPeriodErr?.message).toContain('PERIOD_CLOSED');

    // 5. Imutabilidade de time_bank_entries e snapshot de monthly_timesheets (ate service_role)
    const { data: bankRow } = await admin
      .from('time_bank_entries')
      .select('id')
      .eq('timesheet_id', closed.id)
      .limit(1)
      .single();
    const { error: bankMutErr } = await admin
      .from('time_bank_entries')
      .update({ minutes: 999 })
      .eq('id', bankRow!.id);
    expect(bankMutErr?.code).toBe('42501');

    const { error: snapMutErr } = await admin
      .from('monthly_timesheets')
      .update({ snapshot_json: { tampered: true } })
      .eq('id', closed.id);
    expect(snapMutErr?.code).toBe('42501');
    expect(snapMutErr?.message).toContain('TIMESHEET_SNAPSHOT_IMMUTABLE');

    // 6. Assinatura eletronica: HR nao pode assinar pelo colaborador; CPF errado falha; CPF certo assina com paridade SHA-256
    const { error: hrSignErr } = await hr.client.rpc('sign_monthly_timesheet', {
      p_timesheet_id: closed.id,
      p_cpf_confirmation: emp.cpf,
    });
    expect(hrSignErr?.code).toBe('42501');

    for (const table of ['organization_members', 'employees']) {
      const operator = table === 'employees' ? hr.client : admin;
      const setActive = (active: boolean) =>
        operator
          .from(table)
          .update({ active })
          .eq('organization_id', orgId)
          .eq('user_id', emp.userId)
          .select('active')
          .single();
      expect((await setActive(false)).data?.active).toBe(false);
      try {
        const hidden = await emp.client.from('monthly_timesheets').select('id').eq('id', closed.id);
        expect(hidden.data).toEqual([]);
        const denied = await emp.client.rpc('sign_monthly_timesheet', {
          p_timesheet_id: closed.id,
          p_cpf_confirmation: emp.cpf,
        });
        expect(denied.error?.code).toBe('42501');
      } finally {
        expect((await setActive(true)).data?.active).toBe(true);
      }
    }

    const { error: badCpfErr } = await emp.client.rpc('sign_monthly_timesheet', {
      p_timesheet_id: closed.id,
      p_cpf_confirmation: makeValidCpf(seedBase + 999),
    });
    expect(badCpfErr?.code).toBe('42501');
    expect(badCpfErr?.message).toContain('CPF_MISMATCH');

    const { data: signed, error: signErr } = await emp.client.rpc('sign_monthly_timesheet', {
      p_timesheet_id: closed.id,
      p_cpf_confirmation: emp.cpf,
      p_ip_address: '127.0.0.1',
      p_user_agent: 'Vitest-Integration/1.0',
    });
    expect(signErr).toBeNull();
    expect(signed.status).toBe('SIGNED');

    // Paridade 1:1 do signature_hash Postgres <-> TypeScript!
    expect(
      verifyTimesheetSignatureHash(
        {
          timesheetHash: signed.timesheet_hash,
          signedByUserId: signed.signed_by_user_id,
          signedAtUtc: signed.signed_at,
          employeeCpf: emp.cpf,
        },
        signed.signature_hash,
      ),
    ).toBe(true);

    // Qualquer alteracao apos SIGNED falha com 42501
    const { error: postSignErr } = await admin
      .from('monthly_timesheets')
      .update({ signature_user_agent: 'Adulterado' })
      .eq('id', closed.id);
    expect(postSignErr?.code).toBe('42501');
    expect(postSignErr?.message).toContain('TIMESHEET_SIGNED_IMMUTABLE');
  });
});
