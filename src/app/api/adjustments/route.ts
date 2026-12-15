import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const requestAdjustmentSchema = z.object({
  adjustmentType: z.enum(['INCLUDE_PUNCH', 'DISREGARD_PUNCH', 'EXCUSED_ABSENCE']),
  shiftDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(10, 'Justificativa deve ter pelo menos 10 caracteres.'),
  organizationId: z.string().uuid().nullable().optional(),
  employeeId: z.string().uuid().nullable().optional(),
  requestedPunchedAt: z.string().datetime().nullable().optional(),
  requestedPunchType: z.enum(['IN', 'BREAK_OUT', 'BREAK_IN', 'OUT']).nullable().optional(),
  targetPunchId: z.string().uuid().nullable().optional(),
  excusedMinutes: z.number().int().min(1).max(1440).nullable().optional(),
  absenceCategory: z
    .enum(['MEDICAL_CERTIFICATE', 'LEGAL_LEAVE', 'COMPANY_EXCUSED', 'OTHER'])
    .nullable()
    .optional(),
});

function codeFromError(message: string): string {
  return message.split(':')[0]?.trim() ?? 'ADJUSTMENT_ERROR';
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON invalido.' }, { status: 400 });
  }

  const parsed = requestAdjustmentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: 'INVALID_INPUT',
        message: 'Dados do ajuste invalidos.',
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ code: 'UNAUTHORIZED', message: 'Nao autenticado.' }, { status: 401 });
  }

  const input = parsed.data;
  const { data, error } = await supabase.rpc('request_punch_adjustment', {
    p_adjustment_type: input.adjustmentType,
    p_shift_date: input.shiftDate,
    p_reason: input.reason,
    p_organization_id: input.organizationId ?? undefined,
    p_employee_id: input.employeeId ?? undefined,
    p_requested_punched_at: input.requestedPunchedAt ?? undefined,
    p_requested_punch_type: input.requestedPunchType ?? undefined,
    p_target_punch_id: input.targetPunchId ?? undefined,
    p_excused_minutes: input.excusedMinutes ?? undefined,
    p_absence_category: input.absenceCategory ?? undefined,
  });

  if (error) {
    const code = codeFromError(error.message);
    if (code === 'UNAUTHORIZED') {
      return NextResponse.json({ code, message: 'Sessao invalida.' }, { status: 401 });
    }
    if (code === 'FORBIDDEN' || code === 'EMPLOYEE_INACTIVE') {
      return NextResponse.json({ code, message: error.message }, { status: 403 });
    }
    if (code === 'AMBIGUOUS_EMPLOYMENT' || error.code === '23505') {
      return NextResponse.json(
        {
          code: error.code === '23505' ? 'DUPLICATE_DISREGARD' : code,
          message:
            error.code === '23505'
              ? 'Ja existe uma solicitacao ativa de desconsideracao para esta batida.'
              : error.message,
        },
        { status: 409 },
      );
    }
    return NextResponse.json({ code, message: error.message }, { status: 422 });
  }

  return NextResponse.json({ adjustment: data }, { status: 201 });
}
