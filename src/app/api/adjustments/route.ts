import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';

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

  const input = parsed.data;
  const scope = await activeWrite(input.organizationId);
  if (scope instanceof NextResponse) return scope;
  const { supabase, organizationId } = scope;

  const { data, error } = await supabase.rpc('request_punch_adjustment', {
    p_adjustment_type: input.adjustmentType,
    p_shift_date: input.shiftDate,
    p_reason: input.reason,
    p_organization_id: organizationId,
    p_employee_id: input.employeeId ?? undefined,
    p_requested_punched_at: input.requestedPunchedAt ?? undefined,
    p_requested_punch_type: input.requestedPunchType ?? undefined,
    p_target_punch_id: input.targetPunchId ?? undefined,
    p_excused_minutes: input.excusedMinutes ?? undefined,
    p_absence_category: input.absenceCategory ?? undefined,
  });

  if (error) {
    return apiErrorResponse(error, '/api/adjustments', {
      DUPLICATE: { message: 'Já existe uma solicitação ativa de desconsideração para esta batida.' },
    });
  }

  return NextResponse.json({ adjustment: data }, { status: 201 });
}
