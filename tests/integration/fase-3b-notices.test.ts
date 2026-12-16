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

async function createAuthedClient(
  email: string,
  password: string,
): Promise<{ userId: string; client: SupabaseClient }> {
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
  if (signInErr) throw new Error(signInErr.message);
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
  const root = String(10_000_000 + (seed % 899_999_999)).padStart(8, '0');
  const digits = Array.from(`${root}0001`, Number);
  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const r1 = digits.reduce((acc, d, i) => acc + d * w1[i]!, 0) % 11;
  digits.push(r1 < 2 ? 0 : 11 - r1);
  const r2 = digits.reduce((acc, d, i) => acc + d * w2[i]!, 0) % 11;
  digits.push(r2 < 2 ? 0 : 11 - r2);
  return digits.join('');
}

describe('Fase 3B Integration — Mural de Avisos, Segmentação por Filial e Ciência Imutável', () => {
  const runTag = randomUUID().slice(0, 8);
  const seedBase = Math.floor(Math.random() * 150_000) + 1_100_000;

  let orgId: string;
  let companyId: string;
  let branchAId: string;
  let branchBId: string;
  let hr: { userId: string; client: SupabaseClient };
  let empA: { userId: string; client: SupabaseClient; employeeId: string };
  let empB: { userId: string; client: SupabaseClient; employeeId: string };

  beforeAll(async () => {
    const { data: org, error: oErr } = await admin
      .from('organizations')
      .insert({ name: `Org 3B ${runTag}`, slug: `org-3b-${runTag}` })
      .select('id')
      .single();
    if (oErr || !org) throw new Error(oErr?.message);
    orgId = org.id;

    const { data: comp, error: cErr } = await admin
      .from('companies')
      .insert({
        organization_id: orgId,
        legal_name: `Empresa 3B ${runTag} Ltda`,
        trade_name: 'Empresa 3B',
        cnpj: makeValidCnpj(seedBase + 1),
      })
      .select('id')
      .single();
    if (cErr || !comp) throw new Error(cErr?.message);
    companyId = comp.id;

    const { data: branches, error: bErr } = await admin
      .from('branches')
      .insert([
        {
          organization_id: orgId,
          company_id: companyId,
          name: 'Filial A',
          timezone: 'America/Sao_Paulo',
          geofence_mode: 'NONE',
        },
        {
          organization_id: orgId,
          company_id: companyId,
          name: 'Filial B',
          timezone: 'America/Sao_Paulo',
          geofence_mode: 'NONE',
        },
      ])
      .select('id, name');
    if (bErr || !branches || branches.length !== 2) throw new Error(bErr?.message);
    branchAId = branches.find((b) => b.name === 'Filial A')!.id;
    branchBId = branches.find((b) => b.name === 'Filial B')!.id;

    const { data: sched, error: sErr } = await admin
      .from('work_schedules')
      .insert({
        organization_id: orgId,
        name: '5x2 3B',
        schedule_type: '5x2',
        daily_expected_minutes: 480,
        break_minutes: 60,
        entry_time: '08:00:00',
        exit_time: '17:00:00',
        config: { workDays: [1, 2, 3, 4, 5] },
      })
      .select('id')
      .single();
    if (sErr || !sched) throw new Error(sErr?.message);

    const hrAuth = await createAuthedClient(`hr-3b-${runTag}@neuroponto.local`, 'NeuroPonto123!');
    const empAAuth = await createAuthedClient(`empa-3b-${runTag}@neuroponto.local`, 'NeuroPonto123!');
    const empBAuth = await createAuthedClient(`empb-3b-${runTag}@neuroponto.local`, 'NeuroPonto123!');

    await admin.from('organization_members').insert([
      { organization_id: orgId, user_id: hrAuth.userId, role: 'hr' },
      { organization_id: orgId, user_id: empAAuth.userId, role: 'employee' },
      { organization_id: orgId, user_id: empBAuth.userId, role: 'employee' },
    ]);

    const { data: eA } = await admin
      .from('employees')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        branch_id: branchAId,
        work_schedule_id: sched.id,
        user_id: empAAuth.userId,
        full_name: 'Colaborador Filial A',
        cpf: makeValidCpf(seedBase + 10),
        admission_date: '2025-01-10',
      })
      .select('id')
      .single();

    const { data: eB } = await admin
      .from('employees')
      .insert({
        organization_id: orgId,
        company_id: companyId,
        branch_id: branchBId,
        work_schedule_id: sched.id,
        user_id: empBAuth.userId,
        full_name: 'Colaborador Filial B',
        cpf: makeValidCpf(seedBase + 11),
        admission_date: '2025-01-10',
      })
      .select('id')
      .single();

    hr = hrAuth;
    empA = { ...empAAuth, employeeId: eA!.id };
    empB = { ...empBAuth, employeeId: eB!.id };
  });

  it('impõe RBAC, segmentação por filial, idempotência e imutabilidade append-only de confirmações de leitura', async () => {
    // 1. Colaborador não pode publicar aviso
    const { error: empPubErr } = await empA.client.rpc('create_notice', {
      p_organization_id: orgId,
      p_title: 'Aviso Indevido',
      p_body: 'Colaborador nao tem permissao para publicar',
    });
    expect(empPubErr).not.toBeNull();
    expect(empPubErr?.code).toBe('42501');

    // 2. RH publica aviso global da organização e aviso restrito à Filial B
    const { data: globalNotice, error: gErr } = await hr.client.rpc('create_notice', {
      p_organization_id: orgId,
      p_title: 'Fechamento de Ponto Dezembro',
      p_body: 'Favor revisar batidas até o último dia útil do mês.',
      p_priority: 'IMPORTANT',
      p_requires_ack: true,
    });
    expect(gErr).toBeNull();
    const globalNoticeId = (globalNotice as { id: string }).id;

    const { data: branchBNotice, error: bErr } = await hr.client.rpc('create_notice', {
      p_organization_id: orgId,
      p_title: 'Manutenção Portaria Filial B',
      p_body: 'Totem da Filial B passará por manutenção às 14h.',
      p_priority: 'URGENT',
      p_requires_ack: true,
      p_branch_id: branchBId,
    });
    expect(bErr).toBeNull();
    const branchBNoticeId = (branchBNotice as { id: string }).id;

    // 3. Colaborador A vê apenas o aviso global; Colaborador B vê ambos
    const { data: empANotices } = await empA.client.from('notices').select('id');
    expect(empANotices?.map((n) => n.id)).toEqual([globalNoticeId]);

    const { data: empBNotices } = await empB.client.from('notices').select('id');
    expect(empBNotices?.map((n) => n.id).sort()).toEqual([globalNoticeId, branchBNoticeId].sort());

    // 4. Colaborador A NÃO consegue dar ciência no aviso exclusivo da Filial B
    const { error: outOfScopeErr } = await empA.client.rpc('acknowledge_notice', {
      p_notice_id: branchBNoticeId,
    });
    expect(outOfScopeErr).not.toBeNull();
    expect(outOfScopeErr?.message).toContain('NOTICE_OUT_OF_SCOPE');

    // 5. Colaborador A confirma leitura do aviso global (idempotente)
    const { data: ack1, error: ackErr1 } = await empA.client.rpc('acknowledge_notice', {
      p_notice_id: globalNoticeId,
      p_ip_address: '177.20.10.5',
      p_user_agent: 'Vitest-3B/1.0',
    });
    expect(ackErr1).toBeNull();
    expect((ack1 as { already_acknowledged: boolean }).already_acknowledged).toBe(false);

    const { data: ack2, error: ackErr2 } = await empA.client.rpc('acknowledge_notice', {
      p_notice_id: globalNoticeId,
    });
    expect(ackErr2).toBeNull();
    expect((ack2 as { already_acknowledged: boolean }).already_acknowledged).toBe(true);

    // 6. Imutabilidade append-only: UPDATE e DELETE em notice_acknowledgments falham com 42501
    const ackId = (ack1 as { id: string }).id;
    const { error: delErr } = await admin
      .from('notice_acknowledgments')
      .delete()
      .eq('id', ackId);
    expect(delErr).not.toBeNull();
    expect(delErr?.code).toBe('42501');

    const { error: updErr } = await admin
      .from('notice_acknowledgments')
      .update({ acknowledged_user_agent: 'tampered' })
      .eq('id', ackId);
    expect(updErr).not.toBeNull();
    expect(updErr?.code).toBe('42501');

    // 7. Arquivar aviso oculta para colaboradores e impede novas confirmações, preservando histórico no RH
    const { error: archErr } = await hr.client.rpc('archive_notice', {
      p_notice_id: globalNoticeId,
    });
    expect(archErr).toBeNull();

    const { data: empAAfterArchive } = await empA.client.from('notices').select('id');
    expect(empAAfterArchive).toEqual([]);

    const { error: ackArchivedErr } = await empB.client.rpc('acknowledge_notice', {
      p_notice_id: globalNoticeId,
    });
    expect(ackArchivedErr).not.toBeNull();
    expect(ackArchivedErr?.message).toContain('NOTICE_NOT_AVAILABLE');

    const { data: hrAcks } = await hr.client
      .from('notice_acknowledgments')
      .select('id, employee_id')
      .eq('notice_id', globalNoticeId);
    expect(hrAcks).toHaveLength(1);
    expect(hrAcks?.[0]?.employee_id).toBe(empA.employeeId);
  });
});
