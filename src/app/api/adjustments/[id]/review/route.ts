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

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });
  }

  const { data, error } = await supabase.rpc('review_punch_adjustment', {
    p_adjustment_id: id,
    p_decision: parsed.data.decision,
    p_review_note: parsed.data.reviewNote ?? undefined,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'REVIEW_ERROR';
    if (code === 'SELF_APPROVAL_FORBIDDEN') {
      return NextResponse.json(
        {
          code,
          message:
            'Auto-aprovacao bloqueada por segregacao de funcoes. Outro gestor/RH ou o owner deve revisar.',
        },
        { status: 403 },
      );
    }
    if (code === 'FORBIDDEN') {
      return NextResponse.json({ code, message: 'Sem permissao para revisar ajustes.' }, { status: 403 });
    }
    if (code === 'ALREADY_REVIEWED') {
      return NextResponse.json({ code, message: 'Este ajuste ja foi finalizado.' }, { status: 409 });
    }
    if (code === 'REVIEW_NOTE_REQUIRED') {
      return NextResponse.json(
        { code, message: 'Informe um motivo de rejeicao com pelo menos 5 caracteres.' },
        { status: 422 },
      );
    }
    return NextResponse.json({ code, message: error.message }, { status: 400 });
  }

  return NextResponse.json({ review: data });
}
