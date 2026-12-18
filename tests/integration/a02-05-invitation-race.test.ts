import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: '.env.local' });
dotenv.config();

// A02-05: o resgate do convite é de uso único mesmo sob disputa, respeita a expiração,
// preserva o papel existente e uma tentativa recusada não deixa nenhum efeito.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54422/postgres';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

type Authed = { userId: string; client: SupabaseClient };
type RpcResult = { data: unknown; error: { message: string; code?: string } | null };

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

describe('A02-05 Integration — expiração e concorrência do convite', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 1_000_000;
  let cpfSeq = 0;
  let orgId = '';
  let companyId = '';
  let branchId = '';
  let scheduleId = '';
  let hr: Authed;
  let db: pg.Client;

  async function newEmployee(name: string, cpf = cpfFrom(seed + ++cpfSeq)) {
    const row = await single<{ id: string }>(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: branchId, work_schedule_id: scheduleId,
      full_name: name, cpf, admission_date: '2026-01-05',
    }).select('id').single());
    return { id: row.id, cpf };
  }

  async function invite(employeeId: string): Promise<{ id: string; token: string }> {
    const { data, error } = await hr.client.rpc('create_employee_invitation', { p_employee_id: employeeId, p_expires_hours: 24 });
    if (error) throw new Error(error.message);
    return data as { id: string; token: string };
  }

  async function state(employeeId: string, invitationId: string, users: string[]) {
    const emp = await single<{ user_id: string | null }>(admin.from('employees').select('user_id').eq('id', employeeId).single());
    const inv = await single<{ claimed_at: string | null; claimed_by_user_id: string | null; revoked_at: string | null }>(
      admin.from('employee_invitations').select('claimed_at,claimed_by_user_id,revoked_at').eq('id', invitationId).single(),
    );
    const { data: members } = await admin.from('organization_members').select('user_id,role,active')
      .eq('organization_id', orgId).in('user_id', users);
    return { userId: emp.user_id, inv, members: members ?? [] };
  }

  // async: o builder do supabase-js só envia a requisição quando alguém chama then().
  const claim = async (who: Authed, token: string, cpf: string): Promise<RpcResult> =>
    await who.client.rpc('claim_employee_invitation', { p_token: token, p_cpf: cpf });

  beforeAll(async () => {
    db = new pg.Client({ connectionString: DB_URL });
    await db.connect();
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org A0205 ${tag}`, slug: `org-a0205-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa A0205 ${tag} Ltda`, trade_name: 'Empresa A0205', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    branchId = (await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Matriz A0205', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single())).id;
    scheduleId = (await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 A0205', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
    }).select('id').single())).id;
    hr = await authed(`hr-a0205-${tag}@test.local`);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: hr.userId, role: 'hr' }).select('id'));
  });

  afterAll(async () => {
    await db?.end();
  });

  it('convite expirado é recusado sem nenhum efeito', async () => {
    const emp = await newEmployee('Expirado A0205');
    const inv = await invite(emp.id);
    await single(admin.from('employee_invitations').update({
      created_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    }).eq('id', inv.id).select('id'));
    const user = await authed(`exp-a0205-${tag}@test.local`);

    const res = await claim(user, inv.token, emp.cpf);
    expect(res.error?.message).toContain('INVITATION_EXPIRED');
    const after = await state(emp.id, inv.id, [user.userId]);
    expect(after).toEqual({ userId: null, inv: { claimed_at: null, claimed_by_user_id: null, revoked_at: null }, members: [] });
  });

  it('dois usuários disputando o mesmo token: exatamente um vínculo', async () => {
    for (let round = 0; round < 5; round++) {
      const emp = await newEmployee(`Disputa ${round} A0205`);
      const inv = await invite(emp.id);
      const [a, b] = await Promise.all([authed(`ra${round}-a0205-${tag}@test.local`), authed(`rb${round}-a0205-${tag}@test.local`)]);

      const results = await Promise.all([claim(a, inv.token, emp.cpf), claim(b, inv.token, emp.cpf)]);
      const ok = results.filter((r) => !r.error);
      const failed = results.filter((r) => r.error);
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect(failed[0]!.error!.message).toContain('INVITATION_ALREADY_CLAIMED');

      const winner = results[0]!.error ? b : a;
      const after = await state(emp.id, inv.id, [a.userId, b.userId]);
      expect(after.userId).toBe(winner.userId);
      expect(after.inv.claimed_by_user_id).toBe(winner.userId);
      expect(after.members).toEqual([{ user_id: winner.userId, role: 'employee', active: true }]);
    }
  });

  it('mesmo usuário com duas requisições simultâneas: uma confirmação só', async () => {
    for (let round = 0; round < 5; round++) {
      const emp = await newEmployee(`Duplo ${round} A0205`);
      const inv = await invite(emp.id);
      const user = await authed(`dup${round}-a0205-${tag}@test.local`);

      const results = await Promise.all([claim(user, inv.token, emp.cpf), claim(user, inv.token, emp.cpf)]);
      expect(results.filter((r) => !r.error)).toHaveLength(1);
      expect(results.find((r) => r.error)!.error!.message).toContain('INVITATION_ALREADY_CLAIMED');
      const after = await state(emp.id, inv.id, [user.userId]);
      expect(after.userId).toBe(user.userId);
      expect(after.members).toHaveLength(1);
    }
  });

  it('resgate disputando com a reemissão pelo RH não termina em deadlock', async () => {
    const emp = await newEmployee('Reemissão A0205');
    const inv = await invite(emp.id);
    const user = await authed(`reissue-a0205-${tag}@test.local`);

    // O RH já travou o colaborador (primeiro passo de create_employee_invitation) quando o resgate chega.
    await db.query('BEGIN');
    let reissueError: unknown = null;
    let claimed: RpcResult;
    try {
      await db.query('SELECT 1 FROM public.employees WHERE id = $1 FOR UPDATE', [emp.id]);
      const pending = claim(user, inv.token, emp.cpf);
      await new Promise((r) => setTimeout(r, 600));
      await db.query('SET LOCAL ROLE authenticated');
      await db.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: hr.userId, role: 'authenticated' })]);
      try {
        await db.query('SELECT public.create_employee_invitation($1, 24)', [emp.id]);
        await db.query('COMMIT');
      } catch (e) {
        reissueError = e;
        await db.query('ROLLBACK');
      }
      claimed = await pending;
    } catch (e) {
      await db.query('ROLLBACK').catch(() => undefined);
      throw e;
    }

    expect(reissueError).toBeNull();
    expect(claimed.error?.code).not.toBe('40P01');
    expect(claimed.error?.message).toContain('INVITATION_REVOKED');
    const after = await state(emp.id, inv.id, [user.userId]);
    expect(after.userId).toBeNull();
    expect(after.members).toEqual([]);
    const { data: open } = await admin.from('employee_invitations').select('id')
      .eq('employee_id', emp.id).is('claimed_at', null).is('revoked_at', null);
    expect(open).toHaveLength(1);
  });

  it('usuário que já é RH resgata o próprio cadastro e continua RH', async () => {
    const hrSelf = await authed(`hrself-a0205-${tag}@test.local`);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: hrSelf.userId, role: 'hr' }).select('id'));
    const emp = await newEmployee('RH Colaborador A0205');
    const inv = await invite(emp.id);

    const res = await claim(hrSelf, inv.token, emp.cpf);
    expect(res.error).toBeNull();
    const after = await state(emp.id, inv.id, [hrSelf.userId]);
    expect(after.userId).toBe(hrSelf.userId);
    expect(after.members).toEqual([{ user_id: hrSelf.userId, role: 'hr', active: true }]);
  });

  it('CPF incorreto e participação suspensa não gravam nada', async () => {
    const emp = await newEmployee('Recusas A0205');
    const inv = await invite(emp.id);
    const stranger = await authed(`cpf-a0205-${tag}@test.local`);
    const wrong = await claim(stranger, inv.token, cpfFrom(seed + 99_999));
    expect(wrong.error?.message).toContain('CPF_MISMATCH');

    const suspended = await authed(`susp-a0205-${tag}@test.local`);
    await single(admin.from('organization_members').insert({
      organization_id: orgId, user_id: suspended.userId, role: 'manager', active: false,
    }).select('id'));
    const refused = await claim(suspended, inv.token, emp.cpf);
    expect(refused.error?.message).toContain('MEMBERSHIP_REVOKED');

    const after = await state(emp.id, inv.id, [stranger.userId, suspended.userId]);
    expect(after.userId).toBeNull();
    expect(after.inv).toEqual({ claimed_at: null, claimed_by_user_id: null, revoked_at: null });
    expect(after.members).toEqual([{ user_id: suspended.userId, role: 'manager', active: false }]);
  });

  it('conta já vinculada a outro cadastro da mesma empresa recebe erro específico', async () => {
    const first = await newEmployee('Primeiro Vínculo A0205');
    const second = await newEmployee('Segundo Vínculo A0205');
    const user = await authed(`twice-a0205-${tag}@test.local`);
    const inv1 = await invite(first.id);
    expect((await claim(user, inv1.token, first.cpf)).error).toBeNull();

    const inv2 = await invite(second.id);
    const res = await claim(user, inv2.token, second.cpf);
    expect(res.error?.message).toContain('USER_ALREADY_LINKED_IN_COMPANY');
    const after = await state(second.id, inv2.id, [user.userId]);
    expect(after.userId).toBeNull();
    expect(after.inv.claimed_at).toBeNull();
  });
});
