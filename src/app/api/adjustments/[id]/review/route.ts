import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';

const reviewSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reviewNote: z.string().trim().max(500).nullable().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ message: 'ID de ajuste invalido.' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON invalido.' }, { status: 400 });
  }

  const parsed = reviewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ message: 'Decisao invalida.' }, { status: 400 });
  }

  const scope = await activeWrite(undefined, { table: 'punch_adjustments', id });
  if (scope instanceof NextResponse) return scope;
  const { supabase } = scope;

  const { data, error } = await supabase.rpc('review_punch_adjustment', {
    p_adjustment_id: id,
    p_decision: parsed.data.decision,
    p_review_note: parsed.data.reviewNote ?? undefined,
  });

  if (error) {
    return apiErrorResponse(error, '/api/adjustments/[id]/review', {
      SELF_APPROVAL_FORBIDDEN: {
        message: 'Autoaprovação bloqueada por segregação de funções. Outro gestor/RH ou o owner deve revisar.',
      },
      FORBIDDEN: { message: 'Sem permissão para revisar ajustes.' },
      ALREADY_REVIEWED: { message: 'Este ajuste já foi finalizado.' },
      REVIEW_NOTE_REQUIRED: { message: 'Informe um motivo de rejeição com pelo menos 5 caracteres.' },
    });
  }

  return NextResponse.json({ review: data });
}
