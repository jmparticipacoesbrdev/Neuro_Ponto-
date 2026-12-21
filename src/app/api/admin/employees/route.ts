import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import { isValidCpf } from '@/domain/validators/cpf';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { recordUnavailable } from '@/infrastructure/repositories/active-write';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const createEmployeeSchema = z.object({
  companyId: z.string().uuid(),
  branchId: z.string().uuid(),
  workScheduleId: z.string().uuid(),
  esocialRegistration: z.string().trim().min(1).max(30).nullable().optional(),
  fullName: z.string().trim().min(2),
  cpf: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => isValidCpf(v), 'CPF invalido.'),
  admissionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  geofenceModeOverride: z.enum(['STRICT', 'AUDIT', 'NONE']).nullable().optional(),
});

const patchEmployeeSchema = z.object({
  id: z.string().uuid(),
  esocialRegistration: z.string().trim().min(1).max(30).nullable().optional(),
  fullName: z.string().trim().min(2).optional(),
  branchId: z.string().uuid().optional(),
  workScheduleId: z.string().uuid().optional(),
  geofenceModeOverride: z.enum(['STRICT', 'AUDIT', 'NONE']).nullable().optional(),
  // Exceção de métodos de comprovação de local (null = herda da filial).
  punchVerificationMethodsOverride: z.array(z.enum(['GPS', 'NETWORK', 'QR'])).min(1).max(3).nullable().optional(),
  active: z.boolean().optional(),
  terminatedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = createEmployeeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { message: parsed.error.issues[0]?.message ?? 'Dados de colaborador invalidos.' },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('employees')
    .insert({
      organization_id: session.activeOrg.organizationId,
      company_id: parsed.data.companyId,
      branch_id: parsed.data.branchId,
      work_schedule_id: parsed.data.workScheduleId,
      user_id: null,
      esocial_registration: parsed.data.esocialRegistration ?? null,
      full_name: parsed.data.fullName,
      cpf: parsed.data.cpf,
      admission_date: parsed.data.admissionDate,
      geofence_mode_override: parsed.data.geofenceModeOverride ?? null,
    })
    .select('*')
    .single();

  if (error) {
    return apiErrorResponse(error, '/api/admin/employees', { DUPLICATE: { message: 'Já existe um colaborador ativo com este CPF ou esta conta nesta empresa.' } });
  }

  return NextResponse.json({ employee: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = patchEmployeeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('employees')
    .update({
      ...(parsed.data.esocialRegistration !== undefined ? { esocial_registration: parsed.data.esocialRegistration } : {}),
      ...(parsed.data.fullName !== undefined ? { full_name: parsed.data.fullName } : {}),
      ...(parsed.data.branchId !== undefined ? { branch_id: parsed.data.branchId } : {}),
      ...(parsed.data.workScheduleId !== undefined
        ? { work_schedule_id: parsed.data.workScheduleId }
        : {}),
      ...(parsed.data.geofenceModeOverride !== undefined
        ? { geofence_mode_override: parsed.data.geofenceModeOverride }
        : {}),
      ...(parsed.data.punchVerificationMethodsOverride !== undefined
        ? {
            punch_verification_methods_override:
              parsed.data.punchVerificationMethodsOverride === null
                ? null
                : Array.from(new Set(parsed.data.punchVerificationMethodsOverride)),
          }
        : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
      ...(parsed.data.terminatedAt !== undefined ? { terminated_at: parsed.data.terminatedAt } : {}),
    })
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId)
    .select('*')
    .maybeSingle();

  if (error) {
    return apiErrorResponse(error, '/api/admin/employees', { DUPLICATE: { message: 'Já existe um colaborador ativo com este CPF ou esta conta nesta empresa.' } });
  }

  // A03-03: nenhuma linha (outra organização ou ID inexistente) → mesmo 404, nunca 500.
  if (!data) return recordUnavailable();

  return NextResponse.json({ employee: data });
}
