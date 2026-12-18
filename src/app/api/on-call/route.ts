import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import {
  canAccessPanel,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { recordUnavailable } from '@/infrastructure/repositories/active-write';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const createOnCallSchema = z.object({
  companyId: z.string().uuid(),
  employeeId: z.string().uuid(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  note: z.string().trim().max(300).nullable().optional(),
});

const cancelOnCallSchema = z.object({
  id: z.string().uuid(),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canAccessPanel(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = createOnCallSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados de sobreaviso invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  // A03-03: colaborador de outra organização responde igual a um inexistente.
  const { data: target, error: targetError } = await supabase.from('employees').select('id')
    .eq('organization_id', session.activeOrg.organizationId).eq('id', parsed.data.employeeId).maybeSingle();
  if (targetError) return NextResponse.json({ message: 'Falha ao validar o registro.' }, { status: 503 });
  if (!target) return recordUnavailable();

  const { data, error } = await supabase
    .from('on_call_shifts')
    .insert({
      organization_id: session.activeOrg.organizationId,
      company_id: parsed.data.companyId,
      employee_id: parsed.data.employeeId,
      starts_at: parsed.data.startsAt,
      ends_at: parsed.data.endsAt,
      note: parsed.data.note ?? null,
      created_by_user_id: session.userId,
    })
    .select('*')
    .single();

  if (error) {
    // A06-01: o banco recusa sobreaviso que toca competência fechada.
    return apiErrorResponse(error, '/api/on-call', { PERIOD_CLOSED: { message: 'Competência fechada: o sobreaviso não pode ser alterado.' } });
  }

  return NextResponse.json({ shift: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canAccessPanel(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = cancelOnCallSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'ID invalido.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('on_call_shifts')
    .update({ status: 'CANCELLED' })
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId)
    .select('id');

  if (error) {
    return apiErrorResponse(error, '/api/on-call', { PERIOD_CLOSED: { message: 'Competência fechada: o sobreaviso não pode ser alterado.' } });
  }

  // A03-03: nada cancelado (outra organização ou ID inexistente) não é sucesso.
  if (!data?.length) return recordUnavailable();

  return NextResponse.json({ ok: true });
}
