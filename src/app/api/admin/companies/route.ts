import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import { isValidCnpj } from '@/domain/validators/cnpj';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { recordUnavailable } from '@/infrastructure/repositories/active-write';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const createCompanySchema = z.object({
  legalName: z.string().trim().min(2),
  tradeName: z.string().trim().min(2),
  cnpj: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => isValidCnpj(v), 'CNPJ invalido.'),
});

const patchCompanySchema = z.object({
  id: z.string().uuid(),
  legalName: z.string().trim().min(2).optional(),
  tradeName: z.string().trim().min(2).optional(),
  timeBankPolicy: z.enum(['NONE', 'BANK_6M', 'BANK_12M']).optional(),
  active: z.boolean().optional(),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = createCompanySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { message: parsed.error.issues[0]?.message ?? 'Dados de empresa invalidos.' },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('companies')
    .insert({
      organization_id: session.activeOrg.organizationId,
      legal_name: parsed.data.legalName,
      trade_name: parsed.data.tradeName,
      cnpj: parsed.data.cnpj,
    })
    .select('*')
    .single();

  if (error) {
    return apiErrorResponse(error, '/api/admin/companies', { DUPLICATE: { message: 'Já existe uma empresa ativa com este CNPJ.' } });
  }

  return NextResponse.json({ company: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = patchCompanySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('companies')
    .update({
      ...(parsed.data.legalName !== undefined ? { legal_name: parsed.data.legalName } : {}),
      ...(parsed.data.tradeName !== undefined ? { trade_name: parsed.data.tradeName } : {}),
      ...(parsed.data.timeBankPolicy !== undefined
        ? { time_bank_policy: parsed.data.timeBankPolicy }
        : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
    })
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId)
    .select('*')
    .maybeSingle();

  if (error) {
    return apiErrorResponse(error, '/api/admin/companies', { DUPLICATE: { message: 'Já existe uma empresa ativa com este CNPJ.' } });
  }

  // A03-03: nenhuma linha (outra organização ou ID inexistente) → mesmo 404, nunca 500.
  if (!data) return recordUnavailable();

  return NextResponse.json({ company: data });
}
