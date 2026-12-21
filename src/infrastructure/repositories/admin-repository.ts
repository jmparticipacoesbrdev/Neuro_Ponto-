import 'server-only';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { PUNCH_VERIFICATION_METHODS, type PunchVerificationMethod } from '@/domain/security/network-proof';

function toMethods(value: readonly string[] | null | undefined): PunchVerificationMethod[] {
  return PUNCH_VERIFICATION_METHODS.filter((m) => (value ?? []).includes(m));
}

export interface AdminDirectoryDTO {
  companies: Array<{
    id: string;
    legalName: string;
    tradeName: string;
    cnpj: string;
    active: boolean;
  }>;
  branches: Array<{
    id: string;
    companyId: string;
    name: string;
    timezone: string;
    latitude: number | null;
    longitude: number | null;
    geofenceRadiusMeters: number | null;
    geofenceMode: 'STRICT' | 'AUDIT' | 'NONE';
    verificationMethods: Array<'GPS' | 'NETWORK' | 'QR'>;
    networks: Array<{ id: string; cidr: string; label: string | null }>;
    active: boolean;
  }>;
  schedules: Array<{
    id: string;
    name: string;
    scheduleType: '5x2' | '6x1' | '12x36' | 'flexible';
    dailyExpectedMinutes: number;
    breakMinutes: number;
    entryTime: string | null;
    exitTime: string | null;
    tolerancePerPunchMinutes: number;
    toleranceDailyMinutes: number;
    config: Record<string, unknown>;
    active: boolean;
  }>;
  employees: Array<{
    id: string;
    companyId: string;
    branchId: string;
    workScheduleId: string;
    userId: string | null;
    fullName: string;
    cpf: string;
    admissionDate: string;
    terminatedAt: string | null;
    geofenceModeOverride: 'STRICT' | 'AUDIT' | 'NONE' | null;
    verificationMethodsOverride: Array<'GPS' | 'NETWORK' | 'QR'> | null;
    active: boolean;
  }>;
}

export async function getAdminDirectory(organizationId: string): Promise<AdminDirectoryDTO> {
  const supabase = await createSupabaseServerClient();

  const [companiesRes, branchesRes, schedulesRes, employeesRes, networksRes] = await Promise.all([
    supabase
      .from('companies')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true }),
    supabase
      .from('branches')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true }),
    supabase
      .from('work_schedules')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true }),
    supabase
      .from('employees')
      .select('*')
      .eq('organization_id', organizationId)
      .order('full_name', { ascending: true }),
    supabase
      .from('branch_networks')
      .select('id, branch_id, cidr, label')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true }),
  ]);

  return {
    companies: (companiesRes.data ?? []).map((c) => ({
      id: c.id,
      legalName: c.legal_name,
      tradeName: c.trade_name,
      cnpj: c.cnpj.trim(),
      active: c.active,
    })),
    branches: (branchesRes.data ?? []).map((b) => ({
      id: b.id,
      companyId: b.company_id,
      name: b.name,
      timezone: b.timezone,
      latitude: b.latitude,
      longitude: b.longitude,
      geofenceRadiusMeters: b.geofence_radius_meters,
      geofenceMode: b.geofence_mode as 'STRICT' | 'AUDIT' | 'NONE',
      verificationMethods: toMethods(b.punch_verification_methods),
      networks: (networksRes.data ?? [])
        .filter((n) => n.branch_id === b.id)
        .map((n) => ({ id: n.id, cidr: String(n.cidr), label: n.label })),
      active: b.active,
    })),
    schedules: (schedulesRes.data ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      scheduleType: s.schedule_type as '5x2' | '6x1' | '12x36' | 'flexible',
      dailyExpectedMinutes: s.daily_expected_minutes,
      breakMinutes: s.break_minutes,
      entryTime: s.entry_time ? s.entry_time.slice(0, 5) : null,
      exitTime: s.exit_time ? s.exit_time.slice(0, 5) : null,
      tolerancePerPunchMinutes: s.tolerance_per_punch_minutes,
      toleranceDailyMinutes: s.tolerance_daily_minutes,
      config:
        s.config && typeof s.config === 'object' && !Array.isArray(s.config)
          ? (s.config as Record<string, unknown>)
          : {},
      active: s.active,
    })),
    employees: (employeesRes.data ?? []).map((e) => ({
      id: e.id,
      companyId: e.company_id,
      branchId: e.branch_id,
      workScheduleId: e.work_schedule_id,
      userId: e.user_id,
      fullName: e.full_name,
      cpf: e.cpf.trim(),
      admissionDate: e.admission_date,
      terminatedAt: e.terminated_at,
      geofenceModeOverride: e.geofence_mode_override as 'STRICT' | 'AUDIT' | 'NONE' | null,
      verificationMethodsOverride: e.punch_verification_methods_override
        ? toMethods(e.punch_verification_methods_override)
        : null,
      active: e.active,
    })),
  };
}
