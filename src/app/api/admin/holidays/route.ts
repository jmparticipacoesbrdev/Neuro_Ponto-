import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { recordUnavailable } from '@/infrastructure/repositories/active-write';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const createHolidaySchema = z.object({
  holidayDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().trim().min(2),
  branchId: z.string().uuid().nullable().optional(),
});

const deleteHolidaySchema = z.object({
  id: z.string().uuid(),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = createHolidaySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados de feriado invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('holidays')
    .insert({
      organization_id: session.activeOrg.organizationId,
      branch_id: parsed.data.branchId ?? null,
      holiday_date: parsed.data.holidayDate,
      name: parsed.data.name,
    })
    .select('*')
    .single();

  if (error) {
    return apiErrorResponse(error, '/api/admin/holidays', { DUPLICATE: { message: 'Já existe um feriado nesta data.' } });
  }

  return NextResponse.json({ holiday: data }, { status: 201 });
}

export async function DELETE(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = deleteHolidaySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'ID invalido.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('holidays')
    .delete()
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId)
    .select('id');

  if (error) {
    return apiErrorResponse(error, '/api/admin/holidays', { DUPLICATE: { message: 'Já existe um feriado nesta data.' } });
  }

  // A03-03: nada apagado (outra organização ou ID inexistente) não é sucesso.
  if (!data?.length) return recordUnavailable();

  return NextResponse.json({ ok: true });
}
