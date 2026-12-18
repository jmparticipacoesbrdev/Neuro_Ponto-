import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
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
    return apiErrorResponse(error, '/api/adjustments/[id]/cancel', {
      FORBIDDEN: { message: 'Apenas o solicitante pode cancelar.' },
      ALREADY_REVIEWED: { message: 'Solicitação já finalizada.' },
    });
  }

  return NextResponse.json({ adjustment: data });
}
