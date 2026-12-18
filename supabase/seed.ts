import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config({ path: '.env.local' });
dotenv.config();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'http://127.0.0.1:54421';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SERVICE_ROLE_KEY) {
  console.error('Erro: defina SUPABASE_SERVICE_ROLE_KEY (ex.: no .env.local) antes de rodar o seed.');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

async function ensureUser(email: string, password: string, fullName: string): Promise<string> {
  const { data: listData, error: listError } = await supabase.auth.admin.listUsers({
    page: 1,
    perPage: 200,
  });

  if (listError) {
    throw new Error(`Falha ao listar usuarios: ${listError.message}`);
  }

  const existing = listData.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
  if (existing) {
    return existing.id;
  }

  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });

  if (error || !data.user) {
    throw new Error(`Falha ao criar usuario ${email}: ${error?.message ?? 'desconhecido'}`);
  }

  return data.user.id;
}

async function main() {
  console.log('Iniciando seed programatico do Neuro Ponto...');

  // 1. Usuarios via auth.admin.createUser() (nunca INSERT manual em auth.users)
  const hrUserId = await ensureUser('rh@neuroponto.local', 'NeuroPonto123!', 'Ana Paula RH');
  const joaoUserId = await ensureUser('joao@neuroponto.local', 'NeuroPonto123!', 'Joao Silva');
  const mariaUserId = await ensureUser('maria@neuroponto.local', 'NeuroPonto123!', 'Maria Oliveira');

  // 2. Organizacao Demo
  const { data: org, error: orgError } = await supabase
    .from('organizations')
    .upsert(
      {
        name: 'Neuro Tech Demo',
        slug: 'neuro-tech-demo',
        active: true,
      },
      { onConflict: 'slug' },
    )
    .select('id')
    .single();

  if (orgError || !org) {
    throw new Error(`Falha ao criar organizacao: ${orgError?.message}`);
  }

  // 3. Empresa (CNPJ valido: 11.222.333/0001-81)
  let { data: company } = await supabase
    .from('companies')
    .select('id')
    .eq('organization_id', org.id)
    .eq('cnpj', '11222333000181')
    .eq('active', true)
    .maybeSingle();

  if (!company) {
    const { data: insertedCompany, error: companyError } = await supabase
      .from('companies')
      .insert({
        organization_id: org.id,
        legal_name: 'Neuro Tech Solucoes em Tecnologia Ltda',
        trade_name: 'Neuro Tech',
        cnpj: '11222333000181',
        active: true,
      })
      .select('id')
      .single();

    if (companyError || !insertedCompany) {
      throw new Error(`Falha ao criar empresa: ${companyError?.message}`);
    }
    company = insertedCompany;
  }

  // 4. Filiais (Matriz STRICT e Filial AUDIT)
  const ensureBranch = async (payload: {
    name: string;
    timezone: string;
    latitude: number;
    longitude: number;
    geofence_radius_meters: number;
    geofence_mode: 'STRICT' | 'AUDIT' | 'NONE';
  }) => {
    const { data: existing } = await supabase
      .from('branches')
      .select('id')
      .eq('organization_id', org.id)
      .eq('company_id', company.id)
      .eq('name', payload.name)
      .maybeSingle();

    if (existing) return existing.id;

    const { data: created, error } = await supabase
      .from('branches')
      .insert({
        organization_id: org.id,
        company_id: company.id,
        ...payload,
      })
      .select('id')
      .single();

    if (error || !created) {
      throw new Error(`Falha ao criar filial ${payload.name}: ${error?.message}`);
    }
    return created.id;
  };

  const matrizBranchId = await ensureBranch({
    name: 'Matriz Paulista (STRICT)',
    timezone: 'America/Sao_Paulo',
    latitude: -23.561414,
    longitude: -46.655881,
    geofence_radius_meters: 150,
    geofence_mode: 'STRICT',
  });

  const filialBranchId = await ensureBranch({
    name: 'Filial Pinheiros (AUDIT)',
    timezone: 'America/Sao_Paulo',
    latitude: -23.567386,
    longitude: -46.693496,
    geofence_radius_meters: 200,
    geofence_mode: 'AUDIT',
  });

  // 5. Escalas de trabalho
  const ensureSchedule = async (payload: {
    name: string;
    schedule_type: '5x2' | '6x1' | '12x36' | 'flexible';
    daily_expected_minutes: number;
    break_minutes: number;
    entry_time: string | null;
    exit_time: string | null;
    config: Record<string, unknown>;
  }) => {
    const { data: existing } = await supabase
      .from('work_schedules')
      .select('id')
      .eq('organization_id', org.id)
      .eq('name', payload.name)
      .maybeSingle();

    if (existing) return existing.id;

    const { data: created, error } = await supabase
      .from('work_schedules')
      .insert({
        organization_id: org.id,
        ...payload,
      })
      .select('id')
      .single();

    if (error || !created) {
      throw new Error(`Falha ao criar escala ${payload.name}: ${error?.message}`);
    }
    return created.id;
  };

  const schedule5x2Id = await ensureSchedule({
    name: 'Comercial 5x2 (08:00-17:00)',
    schedule_type: '5x2',
    daily_expected_minutes: 480,
    break_minutes: 60,
    entry_time: '08:00:00',
    exit_time: '17:00:00',
    config: {
      workDays: [1, 2, 3, 4, 5],
      minIntrajornadaMinutes: 60,
      nightExtensionEnabled: true,
    },
  });

  await ensureSchedule({
    name: 'Plantao Noturno 12x36 (19:00-07:00 Gozado)',
    schedule_type: '12x36',
    daily_expected_minutes: 660,
    break_minutes: 60,
    entry_time: '19:00:00',
    exit_time: '07:00:00',
    config: {
      anchorDate: '2026-12-01',
      breakMode: 'TAKEN',
      minIntrajornadaMinutes: 60,
      nightExtensionEnabled: false,
    },
  });

  await ensureSchedule({
    name: 'Flexivel 8h (Seg-Sex)',
    schedule_type: 'flexible',
    daily_expected_minutes: 480,
    break_minutes: 60,
    // A08-02: horário de referência exigido pelo registro 04 do AEJ (não altera o cálculo).
    entry_time: '09:00:00',
    exit_time: '18:00:00',
    config: {
      workDays: [1, 2, 3, 4, 5],
      minIntrajornadaMinutes: 60,
      nightExtensionEnabled: true,
    },
  });

  // 6. Membros da organizacao
  const members = [
    { organization_id: org.id, user_id: hrUserId, role: 'hr', active: true },
    { organization_id: org.id, user_id: joaoUserId, role: 'employee', active: true },
    { organization_id: org.id, user_id: mariaUserId, role: 'employee', active: true },
  ];

  const { error: membersError } = await supabase
    .from('organization_members')
    .upsert(members, { onConflict: 'organization_id,user_id' });

  if (membersError) {
    throw new Error(`Falha ao vincular membros: ${membersError.message}`);
  }

  // 7. Colaboradores (incluindo pre-cadastro com user_id = NULL)
  const ensureEmployee = async (payload: {
    branch_id: string;
    work_schedule_id: string;
    user_id: string | null;
    full_name: string;
    cpf: string;
    admission_date: string;
  }) => {
    const { data: existing } = await supabase
      .from('employees')
      .select('id')
      .eq('company_id', company.id)
      .eq('cpf', payload.cpf)
      .eq('active', true)
      .maybeSingle();

    if (existing) return existing.id;

    const { data: created, error } = await supabase
      .from('employees')
      .insert({
        organization_id: org.id,
        company_id: company.id,
        ...payload,
      })
      .select('id')
      .single();

    if (error || !created) {
      throw new Error(`Falha ao criar colaborador ${payload.full_name}: ${error?.message}`);
    }
    return created.id;
  };

  await ensureEmployee({
    branch_id: matrizBranchId,
    work_schedule_id: schedule5x2Id,
    user_id: joaoUserId,
    full_name: 'Joao Silva',
    cpf: '11144477735',
    admission_date: '2026-01-10',
  });

  await ensureEmployee({
    branch_id: filialBranchId,
    work_schedule_id: schedule5x2Id,
    user_id: mariaUserId,
    full_name: 'Maria Oliveira',
    cpf: '52998224725',
    admission_date: '2026-02-15',
  });

  await ensureEmployee({
    branch_id: matrizBranchId,
    work_schedule_id: schedule5x2Id,
    user_id: null,
    full_name: 'Carlos Pereira (Pre-cadastro Totem)',
    cpf: '12345678909',
    admission_date: '2026-03-01',
  });

  console.log('Seed concluido com sucesso!');
  console.log('Credenciais de teste (senha: NeuroPonto123!):');
  console.log('  - RH/Painel: rh@neuroponto.local');
  console.log('  - Colaborador (STRICT - Av. Paulista): joao@neuroponto.local');
  console.log('  - Colaborador (AUDIT  - Pinheiros):    maria@neuroponto.local');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
