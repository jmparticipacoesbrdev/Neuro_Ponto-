import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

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

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });

  const { data, error } = await supabase.rpc('review_vacation_request', {
    p_vacation_id: id,
    p_decision: parsed.data.decision,
    p_review_note: parsed.data.reviewNote ?? undefined,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'REVIEW_ERROR';
    const status =
      code === 'SELF_APPROVAL_FORBIDDEN' || code === 'FORBIDDEN'
        ? 403
        : code === 'ALREADY_REVIEWED'
          ? 409
          : 422;
    return NextResponse.json({ code, message: error.message }, { status });
  }

  return NextResponse.json({ review: data });
}
