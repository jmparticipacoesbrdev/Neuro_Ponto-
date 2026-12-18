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
    return NextResponse.json({ message: 'ID invalido.' }, { status: 400 });
  }

  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Decisao invalida.' }, { status: 400 });
  }

  const scope = await activeWrite(undefined, { table: 'vacation_requests', id });
  if (scope instanceof NextResponse) return scope;
  const { supabase } = scope;

  const { data, error } = await supabase.rpc('review_vacation_request', {
    p_vacation_id: id,
    p_decision: parsed.data.decision,
    p_review_note: parsed.data.reviewNote ?? undefined,
  });

  if (error) {
    // A09-01: o banco recusa férias que tocam competência fechada.
    return apiErrorResponse(error, '/api/vacations/[id]/review', {
      PERIOD_CLOSED: { message: 'Competência fechada: as férias deste período não podem ser alteradas.' },
    });
  }

  return NextResponse.json({ review: data });
}
