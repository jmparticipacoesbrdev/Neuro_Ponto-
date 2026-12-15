import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  canAccessPanel,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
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
    return NextResponse.json(
      { message: error.message },
      { status: error.code === '23505' ? 409 : 422 },
    );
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
  const { error } = await supabase
    .from('on_call_shifts')
    .update({ status: 'CANCELLED' })
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId);

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 422 });
  }

  return NextResponse.json({ ok: true });
}
