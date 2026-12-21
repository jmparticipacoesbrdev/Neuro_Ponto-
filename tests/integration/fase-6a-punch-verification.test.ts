import { createHmac, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';

dotenv.config({ path: '.env.local' });
dotenv.config();

// Fase 6A: métodos de comprovação de local (GPS, rede da empresa, QR). Basta um conferir.
// O IP só comprova com a prova HMAC do servidor; chamada direta com IP inventado não passa.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
const CLOSURE_KEY = process.env.CLOSURE_HMAC_KEY ?? '';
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

const proof = (userId: string, idempotencyKey: string, ip: string) =>
  createHmac('sha256', Buffer.from(CLOSURE_KEY, 'hex'))
    .update(`punch-network-v1|${userId}|${idempotencyKey}|${ip}`, 'utf8')
    .digest('hex');

// Filial "Rede": STRICT, só rede da empresa. Filial "Mista": AUDIT, GPS ou rede.
// Filial "Legada": STRICT, GPS + QR (padrão das filiais existentes).
const LAT = -23.5614;
const LNG = -46.6558;

describe('Fase 6A Integration — comprovação de local da batida', () => {
  const tag = randomUUID().slice(0, 8);
  const seed = Math.floor(Math.random() * 300_000) + 400_000;
  let orgId = '';
  let companyId = '';
  const branch: Record<'rede' | 'mista' | 'legada', string> = { rede: '', mista: '', legada: '' };
  const emp: Record<string, Authed> = {};
  const empId: Record<string, string> = {};

  beforeAll(async () => {
    expect(CLOSURE_KEY).toMatch(/^[a-f0-9]{64}$/i);
    orgId = (await single<{ id: string }>(admin.from('organizations').insert({ name: `Org 6A ${tag}`, slug: `org-6a-${tag}` }).select('id').single())).id;
    companyId = (await single<{ id: string }>(admin.from('companies').insert({
      organization_id: orgId, legal_name: `Empresa 6A ${tag} Ltda`, trade_name: 'Empresa 6A', cnpj: cnpjFrom(seed),
    }).select('id').single())).id;
    const rows = await single<{ id: string; name: string }[]>(admin.from('branches').insert([
      { organization_id: orgId, company_id: companyId, name: 'Rede', geofence_mode: 'STRICT', punch_verification_methods: ['NETWORK'] },
      { organization_id: orgId, company_id: companyId, name: 'Mista', geofence_mode: 'AUDIT', punch_verification_methods: ['GPS', 'NETWORK'], latitude: LAT, longitude: LNG, geofence_radius_meters: 150 },
      { organization_id: orgId, company_id: companyId, name: 'Legada', geofence_mode: 'STRICT', punch_verification_methods: ['GPS', 'QR'], latitude: LAT, longitude: LNG, geofence_radius_meters: 150 },
    ]).select('id, name'));
    branch.rede = rows.find((b) => b.name === 'Rede')!.id;
    branch.mista = rows.find((b) => b.name === 'Mista')!.id;
    branch.legada = rows.find((b) => b.name === 'Legada')!.id;
    await single(admin.from('branch_networks').insert([
      { organization_id: orgId, company_id: companyId, branch_id: branch.rede, cidr: '203.0.113.0/24', label: 'Escritório' },
      { organization_id: orgId, company_id: companyId, branch_id: branch.mista, cidr: '198.51.100.10/32' },
    ]).select('id'));
    const schedule = await single<{ id: string }>(admin.from('work_schedules').insert({
      organization_id: orgId, name: '5x2 6A', schedule_type: '5x2', daily_expected_minutes: 480, break_minutes: 60,
      entry_time: '08:00:00', exit_time: '17:00:00',
    }).select('id').single());

    const plan: Array<[string, keyof typeof branch, string[] | null]> = [
      ['redeOk', 'rede', null], ['semProva', 'rede', null], ['foraDaFaixa', 'rede', null], ['replay', 'rede', null],
      ['excecaoQr', 'rede', ['QR']], ['auditSemNada', 'mista', null], ['auditGps', 'mista', null],
      ['legada', 'legada', null], ['hr', 'rede', null],
    ];
    const users = await Promise.all(plan.map(([key]) => authed(`${key.toLowerCase()}-6a-${tag}@test.local`)));
    plan.forEach(([key], i) => { emp[key] = users[i]!; });
    await single(admin.from('organization_members').insert(
      plan.map(([key]) => ({ organization_id: orgId, user_id: emp[key]!.userId, role: key === 'hr' ? 'hr' : 'employee' })),
    ).select('id'));
    const inserted = await single<{ id: string; user_id: string }[]>(admin.from('employees').insert(
      plan.filter(([key]) => key !== 'hr').map(([key, b, override], i) => ({
        organization_id: orgId, company_id: companyId, branch_id: branch[b], work_schedule_id: schedule.id,
        user_id: emp[key]!.userId, full_name: `Colaborador ${key}`, cpf: cpfFrom(seed + i + 1), admission_date: '2025-01-02',
        punch_verification_methods_override: override,
      })),
    ).select('id, user_id'));
    for (const [key] of plan) {
      const row = inserted.find((r) => r.user_id === emp[key]!.userId);
      if (row) empId[key] = row.id;
    }
  });

  const punch = (key: string, extra: Record<string, unknown> = {}, idempotencyKey = randomUUID()) =>
    emp[key]!.client.rpc('register_punch', { p_idempotency_key: idempotencyKey, p_source: 'WEB', ...extra });

  it('rede da empresa com prova do servidor comprova a batida sem GPS', async () => {
    const key = randomUUID();
    const ip = '203.0.113.7';
    const { data, error } = await punch('redeOk', { p_client_ip: ip, p_network_proof: proof(emp.redeOk!.userId, key, ip) }, key);
    expect(error).toBeNull();
    const receipt = data as { location_verification: string; geofence_status: string };
    expect(receipt.location_verification).toBe('NETWORK');
    expect(receipt.geofence_status).toBe('NOT_REQUIRED');
  });

  it('IP enviado direto à RPC, sem prova, não comprova (STRICT recusa)', async () => {
    const { error } = await punch('semProva', { p_client_ip: '203.0.113.7' });
    expect(error?.message).toContain('LOCATION_NOT_VERIFIED');
    expect(error?.message).toContain('methods=NETWORK');
  });

  it('IP fora das redes da filial não comprova, mesmo com prova válida', async () => {
    const key = randomUUID();
    const ip = '192.0.2.50';
    const { error } = await punch('foraDaFaixa', { p_client_ip: ip, p_network_proof: proof(emp.foraDaFaixa!.userId, key, ip) }, key);
    expect(error?.message).toContain('LOCATION_NOT_VERIFIED');
  });

  it('prova de outra batida (outra chave de idempotência) não é reaproveitada', async () => {
    const ip = '203.0.113.7';
    const { error } = await punch('replay', { p_client_ip: ip, p_network_proof: proof(emp.replay!.userId, randomUUID(), ip) });
    expect(error?.message).toContain('LOCATION_NOT_VERIFIED');
  });

  it('exceção do colaborador prevalece sobre a filial (só QR: a batida pelo app não comprova)', async () => {
    const key = randomUUID();
    const ip = '203.0.113.7';
    const { error } = await punch('excecaoQr', { p_client_ip: ip, p_network_proof: proof(emp.excecaoQr!.userId, key, ip) }, key);
    expect(error?.message).toContain('methods=QR');
  });

  it('AUDIT sem nenhuma comprovação grava como UNVERIFIED', async () => {
    const { data, error } = await punch('auditSemNada');
    expect(error).toBeNull();
    const receipt = data as { location_verification: string; geofence_status: string };
    expect(receipt.location_verification).toBe('UNVERIFIED');
    expect(receipt.geofence_status).toBe('NO_LOCATION');
  });

  it('AUDIT com GPS dentro da cerca grava como GPS', async () => {
    const { data, error } = await punch('auditGps', { p_latitude: LAT, p_longitude: LNG, p_accuracy_meters: 10 });
    expect(error).toBeNull();
    const receipt = data as { location_verification: string; geofence_status: string };
    expect(receipt.location_verification).toBe('GPS');
    expect(receipt.geofence_status).toBe('INSIDE');
  });

  it('filial legada (GPS + QR) mantém os códigos históricos de recusa', async () => {
    const { error } = await punch('legada');
    expect(error?.message).toContain('LOCATION_REQUIRED');
    const { error: outErr } = await punch('legada', { p_latitude: LAT + 0.05, p_longitude: LNG });
    expect(outErr?.message).toContain('OUT_OF_GEOFENCE');
  });

  it('redes da filial: RH lê, colaborador não; faixa ampla demais é recusada', async () => {
    const hrRead = await emp.hr!.client.from('branch_networks').select('cidr').eq('organization_id', orgId);
    expect(hrRead.error).toBeNull();
    expect(hrRead.data?.length).toBe(2);
    const empRead = await emp.redeOk!.client.from('branch_networks').select('cidr').eq('organization_id', orgId);
    expect(empRead.data ?? []).toHaveLength(0);
    const empInsert = await emp.redeOk!.client.from('branch_networks').insert({
      organization_id: orgId, company_id: companyId, branch_id: branch.rede, cidr: '192.0.2.0/24',
    });
    expect(empInsert.error).not.toBeNull();
    const broad = await emp.hr!.client.from('branch_networks').insert({
      organization_id: orgId, company_id: companyId, branch_id: branch.rede, cidr: '0.0.0.0/0',
    });
    expect(broad.error?.message).toContain('branch_networks_prefix_check');
  });

  it('GPS entre os métodos exige coordenadas da filial; sem GPS, não', async () => {
    const semCoord = await admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Sem coordenadas', geofence_mode: 'STRICT', punch_verification_methods: ['GPS'],
    });
    expect(semCoord.error?.message).toContain('branches_geofence_coords_check');
    const semMetodo = await admin.from('branches').insert({
      organization_id: orgId, company_id: companyId, name: 'Sem método', geofence_mode: 'AUDIT', punch_verification_methods: [],
    });
    expect(semMetodo.error?.message).toContain('branches_punch_verification_methods_check');
  });
});
