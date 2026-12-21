import 'server-only';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export interface SelfProfileDTO {
  employeeId: string;
  fullName: string;
  cpf: string;
  registration: string | null;
  admissionDate: string;
  companyName: string;
  branchName: string;
  scheduleName: string;
}

/** Cadastro do próprio colaborador na organização ativa (somente leitura; mantido pelo RH). */
export async function getSelfProfile(organizationId: string, userId: string): Promise<SelfProfileDTO | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from('employees')
    .select(
      `
      id,
      full_name,
      cpf,
      esocial_registration,
      admission_date,
      companies!inner ( trade_name ),
      branches!inner ( name ),
      work_schedules!inner ( name )
    `,
    )
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();
  if (!data) return null;

  const one = <T,>(v: T | T[]): T => (Array.isArray(v) ? v[0]! : v);
  return {
    employeeId: data.id,
    fullName: data.full_name,
    cpf: data.cpf.trim(),
    registration: data.esocial_registration,
    admissionDate: data.admission_date,
    companyName: one(data.companies).trade_name,
    branchName: one(data.branches).name,
    scheduleName: one(data.work_schedules).name,
  };
}

/** Último login do usuário (GoTrue). */
export async function getSelfLastSignIn(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getUser();
  return data.user?.last_sign_in_at ?? null;
}

export interface SelfDocumentsDTO {
  employeeFound: boolean;
  timeZone: string;
  timesheets: Array<{
    id: string;
    referenceMonth: string;
    periodStart: string;
    periodEnd: string;
    status: 'CLOSED' | 'SIGNED';
  }>;
  punches: Array<{ id: string; nsr: number; punchedAt: string }>;
  punchesTotal: number;
}

const MAX_RECEIPTS = 1000;

/** Documentos do próprio colaborador: espelhos fechados e comprovantes de registro (REP-P). */
export async function getSelfDocuments(organizationId: string, userId: string): Promise<SelfDocumentsDTO> {
  const supabase = await createSupabaseServerClient();
  const { data: emp } = await supabase
    .from('employees')
    .select('id, branches!inner(timezone)')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();
  if (!emp) {
    return { employeeFound: false, timeZone: 'America/Sao_Paulo', timesheets: [], punches: [], punchesTotal: 0 };
  }
  const branch = Array.isArray(emp.branches) ? emp.branches[0]! : emp.branches;

  const [tsRes, punchRes] = await Promise.all([
    supabase
      .from('monthly_timesheets')
      .select('id, reference_month, period_start, period_end, status')
      .eq('employee_id', emp.id)
      .order('reference_month', { ascending: false }),
    supabase
      .from('time_punches')
      .select('id, nsr, punched_at', { count: 'exact' })
      .eq('employee_id', emp.id)
      .order('punched_at', { ascending: false })
      .limit(MAX_RECEIPTS),
  ]);

  return {
    employeeFound: true,
    timeZone: branch.timezone,
    timesheets: (tsRes.data ?? []).map((t) => ({
      id: t.id,
      referenceMonth: t.reference_month,
      periodStart: t.period_start,
      periodEnd: t.period_end,
      status: t.status as 'CLOSED' | 'SIGNED',
    })),
    punches: (punchRes.data ?? []).map((p) => ({ id: p.id, nsr: p.nsr, punchedAt: p.punched_at })),
    punchesTotal: punchRes.count ?? (punchRes.data ?? []).length,
  };
}
