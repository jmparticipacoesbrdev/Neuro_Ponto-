import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ message: 'ID de ajuste invalido.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });
  }

  const { data, error } = await supabase.rpc('cancel_punch_adjustment', {
    p_adjustment_id: id,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'CANCEL_ERROR';
    if (code === 'FORBIDDEN') {
      return NextResponse.json({ code, message: 'Apenas o solicitante pode cancelar.' }, { status: 403 });
    }
    if (code === 'ALREADY_REVIEWED') {
      return NextResponse.json({ code, message: 'Solicitacao ja finalizada.' }, { status: 409 });
    }
    return NextResponse.json({ code, message: error.message }, { status: 400 });
  }

  return NextResponse.json({ adjustment: data });
}
