import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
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
    return NextResponse.json(
      { message: error.message },
      { status: error.code === '23505' ? 409 : 422 },
    );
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
  const { error } = await supabase
    .from('holidays')
    .delete()
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId);

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 422 });
  }

  return NextResponse.json({ ok: true });
}
