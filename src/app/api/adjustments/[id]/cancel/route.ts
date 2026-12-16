import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ message: 'ID de ajuste invalido.' }, { status: 400 });
  }

  const scope = await activeWrite(undefined, { table: 'punch_adjustments', id });
  if (scope instanceof NextResponse) return scope;
  const { supabase } = scope;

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
