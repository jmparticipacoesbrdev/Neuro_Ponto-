import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function createAuthedClient(email: string, password: string): Promise<{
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

describe('Fase 2A Integration — punch_adjustments, segregacao de funcoes e employee_invitations', () => {
  const runTag = randomUUID().slice(0, 8);
  const seedBase = Math.floor(Math.random() * 400_000) + 500_000;

  let orgId: string;
  let companyId: string;
  let branchId: string;
  let scheduleId: string;

  let owner: { userId: string; client: SupabaseClient; employeeId: string };
  let hr: { userId: string; client: SupabaseClient; employeeId: string };
  let manager: { userId: string; client: SupabaseClient };
  let emp: { userId: string; client: SupabaseClient; employeeId: string };
  let empPunchId: string;
  let unlinkedEmpId: string;
  let unlinkedEmpCpf: string;

  beforeAll(async () => {
    const { data: org, error: oErr } = await admin
      .from('organizations')
      .insert({ name: `Org 2A ${runTag}`, slug: `org-2a-${runTag}` })
      .select('id')
      .single();
    if (oErr || !org) throw new Error(oErr?.message);
    orgId = org.id;

    const { data: comp, error: cErr } = await admin
      .from('companies')
      .insert({
        organization_id: orgId,
        legal_name: `Empresa 2A ${runTag} Ltda`,
        trade_name: 'Empresa 2A',
        cnpj: makeValidCnpj(seedBase + 1),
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
        name: 'Matriz 2A',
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
        name: '5x2 2A',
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

    const uOwner = await createAuthedClient(`owner-2a-${runTag}@test.local`, 'TestPass123!');
    const uHr = await createAuthedClient(`hr-2a-${runTag}@test.local`, 'TestPass123!');
    const uMgr = await createAuthedClient(`mgr-2a-${runTag}@test.local`, 'TestPass123!');
    const uEmp = await createAuthedClient(`emp-2a-${runTag}@test.local`, 'TestPass123!');

    await admin.from('organization_members').insert([
      { organization_id: orgId, user_id: uOwner.userId, role: 'owner' },
      { organization_id: orgId, user_id: uHr.userId, role: 'hr' },
      { organization_id: orgId, user_id: uMgr.userId, role: 'manager' },
      { organization_id: orgId, user_id: uEmp.userId, role: 'employee' },
    ]);

    const mkEmp = async (userId: string | null, name: string, cpf: string) => {
      const { data, error } = await admin
        .from('employees')
        .insert({
          organization_id: orgId,
          company_id: companyId,
          branch_id: branchId,
          work_schedule_id: scheduleId,
          user_id: userId,
          full_name: name,
          cpf,
          admission_date: '2026-01-10',
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(error?.message);
      return data.id;
    };

    owner = {
      ...uOwner,
      employeeId: await mkEmp(uOwner.userId, 'Owner Emp', makeValidCpf(seedBase + 10)),
    };
    hr = {
      ...uHr,
      employeeId: await mkEmp(uHr.userId, 'HR Emp', makeValidCpf(seedBase + 11)),
    };
    manager = uMgr;
    emp = {
      ...uEmp,
      employeeId: await mkEmp(uEmp.userId, 'Regular Emp', makeValidCpf(seedBase + 12)),
    };

    unlinkedEmpCpf = makeValidCpf(seedBase + 13);
    unlinkedEmpId = await mkEmp(null, 'Pre-cadastrado Convite', unlinkedEmpCpf);

    // Registrar 1 batida real para emp (sera alvo de DISREGARD_PUNCH)
    const { data: pData, error: pErr } = await emp.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
    });
    if (pErr || !pData) throw new Error(pErr?.message);
    empPunchId = pData.id;
  });

  it('limits administrators to lower roles and protects membership identity', async () => {
    const operator = await createAuthedClient(`admin-2a-${runTag}@test.local`, 'TestPass123!');
    const created = await owner.client.from('organization_members').insert({
      organization_id: orgId, user_id: operator.userId, role: 'admin',
    });
    expect(created.error).toBeNull();
    const update = (userId: string, fields: Record<string, unknown>) =>
      operator.client.from('organization_members').update(fields)
        .eq('organization_id', orgId).eq('user_id', userId).select('role, active');
    for (const userId of [owner.userId, operator.userId]) {
      const blocked = await update(userId, { role: 'owner', active: false });
      expect(blocked.data).toEqual([]);
    }
    for (const role of ['owner', 'admin']) {
      expect((await update(manager.userId, { role })).error?.code).toBe('42501');
    }
    expect((await update(manager.userId, { user_id: operator.userId })).error?.code).toBe('42501');
    expect((await update(manager.userId, { active: false })).data).toEqual([{ role: 'manager', active: false }]);
    expect((await update(manager.userId, { active: true })).error).toBeNull();
  });

  it('protects employee identity while allowing normal HR edits', async () => {
    for (const fields of [{ user_id: hr.userId }, { cpf: makeValidCpf(seedBase + 60) }, { organization_id: orgId }]) {
      const result = await hr.client.from('employees').update(fields).eq('id', emp.employeeId);
      expect(result.error?.code).toBe('42501');
    }
    const profile = { organization_id: orgId, company_id: companyId, branch_id: branchId,
      work_schedule_id: scheduleId, full_name: 'Cadastro RH', cpf: makeValidCpf(seedBase + 61),
      admission_date: '2026-01-01' };
    const linked = await hr.client.from('employees').insert({ ...profile, user_id: manager.userId });
    expect(linked.error?.code).toBe('42501');
    expect((await hr.client.from('employees').insert({ ...profile, user_id: null })).error).toBeNull();
    const renamed = await hr.client.from('employees').update({ full_name: 'Cadastro atualizado' })
      .eq('id', emp.employeeId).select('full_name').single();
    expect(renamed.data?.full_name).toBe('Cadastro atualizado');
  });

  it('revokes an existing session for reads, requests and cancellations', async () => {
    const request = { p_adjustment_type: 'EXCUSED_ABSENCE', p_shift_date: '2026-12-10',
      p_reason: 'Teste de participação inativa', p_absence_category: 'OTHER' };
    const pending = await emp.client.rpc('request_punch_adjustment', request);
    expect(pending.error).toBeNull();
    const setAccess = (active: boolean) => owner.client.from('organization_members').update({ active })
      .eq('organization_id', orgId).eq('user_id', emp.userId).select('active').single();
    expect((await setAccess(false)).data?.active).toBe(false);
    try {
      for (const table of ['employees', 'companies', 'time_punches', 'punch_adjustments', 'organization_members']) {
        const rows = await emp.client.from(table).select('id').eq('organization_id', orgId);
        expect(rows.error).toBeNull();
        expect(rows.data).toEqual([]);
      }
      const blocked = await emp.client.rpc('cancel_punch_adjustment', { p_adjustment_id: pending.data.id });
      expect(blocked.error?.code).toBe('42501');
      expect((await emp.client.rpc('request_punch_adjustment', request)).error).not.toBeNull();
    } finally {
      expect((await setAccess(true)).data?.active).toBe(true);
    }
    expect((await emp.client.rpc('cancel_punch_adjustment', { p_adjustment_id: pending.data.id })).error).toBeNull();
  });

  it('enforces segregation of duties (blocks HR self-approval, allows owner self-approval) and post-decision immutability', async () => {
    // 1. HR solicita ajuste proprio e tenta aprovar -> SELF_APPROVAL_FORBIDDEN (42501)
    const { data: hrAdj, error: hrReqErr } = await hr.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'EXCUSED_ABSENCE',
      p_shift_date: '2026-12-10',
      p_reason: 'Consulta odontologica com declaracao apresentada',
      p_excused_minutes: 120,
      p_absence_category: 'MEDICAL_CERTIFICATE',
    });
    expect(hrReqErr).toBeNull();

    const { error: selfApproveErr } = await hr.client.rpc('review_punch_adjustment', {
      p_adjustment_id: hrAdj.id,
      p_decision: 'APPROVED',
      p_review_note: 'Aprovando a mim mesmo',
    });
    expect(selfApproveErr?.code).toBe('42501');
    expect(selfApproveErr?.message).toContain('SELF_APPROVAL_FORBIDDEN');

    // Owner aprova o ajuste do HR -> sucesso
    const { data: approvedByOwner, error: approveErr } = await owner.client.rpc(
      'review_punch_adjustment',
      {
        p_adjustment_id: hrAdj.id,
        p_decision: 'APPROVED',
      },
    );
    expect(approveErr).toBeNull();
    expect(approvedByOwner.status).toBe('APPROVED');

    // 2. Owner solicita ajuste proprio e aprova -> permitido pela excecao de owner
    const { data: ownerAdj } = await owner.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'INCLUDE_PUNCH',
      p_shift_date: '2026-12-11',
      p_reason: 'Esqueci de registrar a saida apos reuniao externa',
      p_requested_punched_at: '2026-12-11T20:00:00Z',
      p_requested_punch_type: 'OUT',
    });
    const { data: ownerSelf, error: ownerSelfErr } = await owner.client.rpc(
      'review_punch_adjustment',
      {
        p_adjustment_id: ownerAdj.id,
        p_decision: 'APPROVED',
      },
    );
    expect(ownerSelfErr).toBeNull();
    expect(ownerSelf.status).toBe('APPROVED');

    // 3. Imutabilidade pos-decisao + bloqueio fisico de DELETE (ate service_role!)
    const { error: reReviewErr } = await owner.client.rpc('review_punch_adjustment', {
      p_adjustment_id: hrAdj.id,
      p_decision: 'REJECTED',
      p_review_note: 'Tentando reverter decisao final',
    });
    expect(reReviewErr?.message).toContain('ALREADY_REVIEWED');

    const { error: directUpdateErr } = await admin
      .from('punch_adjustments')
      .update({ reason: 'Adulteracao indevida pos-aprovacao' })
      .eq('id', hrAdj.id);
    expect(directUpdateErr?.code).toBe('42501');
    expect(directUpdateErr?.message).toContain('ADJUSTMENT_IMMUTABLE');

    const { error: deleteErr } = await admin
      .from('punch_adjustments')
      .delete()
      .eq('id', hrAdj.id);
    expect(deleteErr?.code).toBe('42501');
  });

  it('validates future INCLUDE_PUNCH rejection, DISREGARD_PUNCH uniqueness, rejection note requirement and cancellation', async () => {
    // 1. INCLUDE_PUNCH no futuro -> rejeitado
    const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const { error: futureErr } = await emp.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'INCLUDE_PUNCH',
      p_shift_date: '2026-12-20',
      p_reason: 'Tentando registrar horario futuro indevidamente',
      p_requested_punched_at: futureIso,
    });
    expect(futureErr?.message).toContain('FUTURE_PUNCH_NOT_ALLOWED');

    // 2. DISREGARD_PUNCH valido + bloqueio de duplicidade ativa na mesma batida
    const { data: dis1, error: dis1Err } = await emp.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'DISREGARD_PUNCH',
      p_shift_date: '2026-12-15',
      p_reason: 'Batida acidental no celular antes de iniciar expediente',
      p_target_punch_id: empPunchId,
    });
    expect(dis1Err).toBeNull();

    const { error: disDupErr } = await emp.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'DISREGARD_PUNCH',
      p_shift_date: '2026-12-15',
      p_reason: 'Segunda tentativa duplicada de desconsiderar mesma batida',
      p_target_punch_id: empPunchId,
    });
    expect(disDupErr).not.toBeNull();

    // 3. Rejeicao exige review_note >= 5 chars
    const { error: noNoteErr } = await hr.client.rpc('review_punch_adjustment', {
      p_adjustment_id: dis1.id,
      p_decision: 'REJECTED',
      p_review_note: 'nao',
    });
    expect(noNoteErr?.message).toContain('REVIEW_NOTE_REQUIRED');

    const { data: rejected, error: rejErr } = await hr.client.rpc('review_punch_adjustment', {
      p_adjustment_id: dis1.id,
      p_decision: 'REJECTED',
      p_review_note: 'Batida compativel com escala do dia',
    });
    expect(rejErr).toBeNull();
    expect(rejected.status).toBe('REJECTED');

    // 4. Cancelamento pelo solicitante enquanto PENDING
    const { data: toCancel } = await emp.client.rpc('request_punch_adjustment', {
      p_adjustment_type: 'EXCUSED_ABSENCE',
      p_shift_date: '2026-12-14',
      p_reason: 'Solicitacao aberta por engano na data errada',
      p_absence_category: 'OTHER',
    });
    const { data: cancelled, error: cancelErr } = await emp.client.rpc('cancel_punch_adjustment', {
      p_adjustment_id: toCancel.id,
    });
    expect(cancelErr).toBeNull();
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('handles employee_invitations end-to-end (hash-only storage, CPF check, single-use, revocation & manager forbidden)', async () => {
    // Manager nao pode criar convite
    const { error: mgrErr } = await manager.client.rpc('create_employee_invitation', {
      p_employee_id: unlinkedEmpId,
    });
    expect(mgrErr?.code).toBe('42501');

    // HR cria primeiro convite e depois gera um segundo -> primeiro e revogado automaticamente
    const { data: inv1, error: inv1Err } = await hr.client.rpc('create_employee_invitation', {
      p_employee_id: unlinkedEmpId,
      p_expires_hours: 48,
    });
    expect(inv1Err).toBeNull();
    expect(inv1.token).toHaveLength(36);

    const { data: inv2, error: inv2Err } = await hr.client.rpc('create_employee_invitation', {
      p_employee_id: unlinkedEmpId,
      p_expires_hours: 48,
    });
    expect(inv2Err).toBeNull();
    expect(inv2.token).not.toBe(inv1.token);

    // Banco guarda apenas SHA-256 (nunca o token em claro)
    const { data: invRow } = await admin
      .from('employee_invitations')
      .select('token_hash')
      .eq('id', inv2.id)
      .single();
    expect(invRow!.token_hash).toHaveLength(64);
    expect(invRow!.token_hash).not.toContain(inv2.token);

    // Novo usuario criado via Auth (simulando signUp em /ativar)
    const invitedUser = await createAuthedClient(`invited-2a-${runTag}@test.local`, 'TestPass123!');

    // Token revogado falha
    const { error: revokedErr } = await invitedUser.client.rpc('claim_employee_invitation', {
      p_token: inv1.token,
      p_cpf: unlinkedEmpCpf,
    });
    expect(revokedErr?.message).toContain('INVITATION_REVOKED');

    // CPF errado falha (42501) sem consumir convite
    const { error: wrongCpfErr } = await invitedUser.client.rpc('claim_employee_invitation', {
      p_token: inv2.token,
      p_cpf: makeValidCpf(seedBase + 999),
    });
    expect(wrongCpfErr?.code).toBe('42501');
    expect(wrongCpfErr?.message).toContain('CPF_MISMATCH');

    // Uma conta administrativa suspensa não é reativada por um convite de funcionário.
    const suspended = await createAuthedClient(`suspended-${runTag}@test.local`, 'TestPass123!');
    expect((await admin.from('organization_members').insert({
      user_id: suspended.userId, organization_id: orgId, role: 'admin', active: false,
    })).error).toBeNull();
    const refused = await suspended.client.rpc('claim_employee_invitation', {
      p_token: inv2.token, p_cpf: unlinkedEmpCpf,
    });
    expect(refused.error?.message).toContain('MEMBERSHIP_REVOKED');
    const unchanged = await admin.from('organization_members').select('role,active')
      .eq('user_id', suspended.userId).eq('organization_id', orgId).single();
    expect(unchanged.data).toEqual({ role: 'admin', active: false });

    // CPF correto (mesmo formatado com mascara) vincula user_id + organization_members!
    const formattedCpf = `${unlinkedEmpCpf.slice(0, 3)}.${unlinkedEmpCpf.slice(3, 6)}.${unlinkedEmpCpf.slice(6, 9)}-${unlinkedEmpCpf.slice(9)}`;
    const { data: claimed, error: claimErr } = await invitedUser.client.rpc(
      'claim_employee_invitation',
      {
        p_token: inv2.token,
        p_cpf: formattedCpf,
      },
    );
    expect(claimErr).toBeNull();
    expect(claimed.employee_id).toBe(unlinkedEmpId);

    // Reutilizar o mesmo token falha
    const { error: reuseErr } = await invitedUser.client.rpc('claim_employee_invitation', {
      p_token: inv2.token,
      p_cpf: unlinkedEmpCpf,
    });
    expect(reuseErr?.message).toContain('INVITATION_ALREADY_CLAIMED');

    // Usuario recem-ativado ja consegue registrar ponto proprio!
    const { data: firstPunch, error: punchErr } = await invitedUser.client.rpc('register_punch', {
      p_idempotency_key: randomUUID(),
      p_source: 'WEB',
    });
    expect(punchErr).toBeNull();
    expect(firstPunch.employee_id).toBe(unlinkedEmpId);
  });
});
