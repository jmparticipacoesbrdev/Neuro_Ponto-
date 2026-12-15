import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const requestVacationSchema = z.object({
  acquisitionStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  acquisitionEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  entitledDays: z.union([z.literal(12), z.literal(18), z.literal(24), z.literal(30)]).default(30),
  abonoPecuniarioDays: z.number().int().min(0).max(10).default(0),
  organizationId: z.string().uuid().nullable().optional(),
  employeeId: z.string().uuid().nullable().optional(),
});

export async function POST(request: Request) {
  const parsed = requestVacationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados de ferias invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });
  }

  const input = parsed.data;
  const { data, error } = await supabase.rpc('request_vacation', {
    p_acquisition_start: input.acquisitionStart,
    p_acquisition_end: input.acquisitionEnd,
    p_start_date: input.startDate,
    p_end_date: input.endDate,
    p_entitled_days: input.entitledDays,
    p_abono_pecuniario_days: input.abonoPecuniarioDays,
    p_organization_id: input.organizationId ?? undefined,
    p_employee_id: input.employeeId ?? undefined,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'VACATION_ERROR';
    const status = code === 'FORBIDDEN' ? 403 : code === 'VACATION_OVERLAP' ? 409 : 422;
    return NextResponse.json({ code, message: error.message }, { status });
  }

  return NextResponse.json({ vacation: data }, { status: 201 });
}
