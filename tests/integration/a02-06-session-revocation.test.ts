import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: '.env.local' });
dotenv.config();

// A02-06: bloquear, encerrar ou excluir a conta revoga o acesso pela API do Supabase na
// requisição seguinte, e não só quando o access token expira (jwt_expiry).
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

type Session = { userId: string; accessToken: string };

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

// Chamada crua com o token guardado: simula quem copiou o access token antes da revogação.
// token null: requisição anônima (só a apikey, sem Authorization).
async function rest(token: string | null, path: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: ANON_KEY, 'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers,
    },
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

const readMembers = (token: string) => rest(token, 'organization_members?select=organization_id,role');
const punch = (token: string) => rest(token, 'rpc/register_punch', {
  method: 'POST', body: JSON.stringify({ p_idempotency_key: randomUUID(), p_source: 'WEB' }),
});

describe('A02-06 Integration — revogação da sessão na API do Supabase', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 1_400_000;
  let seq = 0;
  let orgId = '';
  let companyId = '';
  let branchId = '';
  let scheduleId = '';

  async function signIn(email: string): Promise<Session> {
    const password = 'TestPass123!';
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
    const client = createClient(SUPABASE_URL, ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: s, error: signErr } = await client.auth.signInWithPassword({ email, password });
    if (signErr || !s.session) throw new Error(signErr?.message);
    return { userId: data.user.id, accessToken: s.session.access_token };
  }

  // Colaborador com vínculo e cadastro de ponto: lê a organização e consegue bater ponto.
  async function employee(label: string): Promise<Session> {
    const session = await signIn(`${label}-a0206-${tag}@test.local`);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: session.userId, role: 'employee' }).select('id'));
    await single(admin.from('employees').insert({
      organization_id: orgId, company_id: companyId, branch_id: branchId, work_schedule_id: scheduleId,
      full_name: `Colaborador ${label} A0206`, cpf: cpfFrom(seed + ++seq), admission_date: '2026-01-05', user_id: session.userId,
    }).select('id'));
    const before = await readMembers(session.accessToken);
    expect(before.status).toBe(200);
    expect(before.body).toHaveLength(1);
    return session;
  }

  function expectRevoked(res: { status: number; body: unknown }) {
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).toContain('SESSION_REVOKED');
  }

  beforeAll(async () => {
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org A0206 ${tag}`, slug: `org-a0206-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa A0206 ${tag} Ltda`, trade_name: 'Empresa A0206', cnpj: cnpjFrom(seed), time_bank_policy: 'BANK_6M',
    }).select('id').single())).id;
    branchId = (await single<{ id: string }>(admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Matriz A0206', geofence_mode: 'NONE', timezone: 'America/Sao_Paulo',
    }).select('id').single())).id;
    scheduleId = (await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 A0206', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00', exit_time: '17:00', config: { workDays: [1, 2, 3, 4, 5] },
    }).select('id').single())).id;
  });

  it('sessão válida lê e grava; a chave anônima continua sem identidade', async () => {
    const ok = await employee('valida');
    const res = await punch(ok.accessToken);
    expect(res.status).toBe(200);
    const anon = await rest(null, 'organization_members?select=id');
    // anon não tem permissão na tabela (comportamento anterior); a trava de sessão não atua sobre ele.
    expect(JSON.stringify(anon.body)).not.toContain('SESSION_REVOKED');
    expect(Array.isArray(anon.body) ? anon.body : []).toEqual([]);
  });

  it('conta bloqueada: o token antigo deixa de valer na requisição seguinte', async () => {
    const s = await employee('ban');
    await admin.auth.admin.updateUserById(s.userId, { ban_duration: '876000h' });
    expectRevoked(await readMembers(s.accessToken));
    expectRevoked(await punch(s.accessToken));
  });

  it('saída global: o token antigo deixa de valer na requisição seguinte', async () => {
    const s = await employee('signout');
    const { error } = await admin.auth.admin.signOut(s.accessToken, 'global');
    expect(error).toBeNull();
    expectRevoked(await readMembers(s.accessToken));
    expectRevoked(await punch(s.accessToken));
  });

  it('conta excluída: o token antigo deixa de valer na requisição seguinte', async () => {
    const s = await signIn(`del-a0206-${tag}@test.local`);
    await single(admin.from('organization_members').insert({ organization_id: orgId, user_id: s.userId, role: 'manager' }).select('id'));
    expect((await readMembers(s.accessToken)).status).toBe(200);
    await single(admin.from('organization_members').delete().eq('user_id', s.userId).select('id'));
    const { error } = await admin.auth.admin.deleteUser(s.userId);
    expect(error).toBeNull();
    expectRevoked(await readMembers(s.accessToken));
  });

  it('vínculo suspenso com o token ainda válido: sem leitura nem gravação na organização', async () => {
    const s = await employee('suspenso');
    await single(admin.from('organization_members').update({ active: false }).eq('user_id', s.userId).eq('organization_id', orgId).select('id'));
    const read = await readMembers(s.accessToken);
    expect(read.status).toBe(200);
    expect(read.body).toEqual([]);
    const res = await punch(s.accessToken);
    expect(res.status).toBeGreaterThanOrEqual(400);
    const { count } = await admin.from('time_punches').select('id', { count: 'exact', head: true })
      .eq('organization_id', orgId).eq('employee_id', (await single<{ id: string }>(
        admin.from('employees').select('id').eq('user_id', s.userId).single())).id);
    expect(count).toBe(0);
  });
});
