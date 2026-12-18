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
    return NextResponse.json({ message: 'ID invalido.' }, { status: 400 });
  }

  const scope = await activeWrite(undefined, { table: 'vacation_requests', id });
  if (scope instanceof NextResponse) return scope;
  const { supabase } = scope;

  const { data, error } = await supabase.rpc('cancel_vacation_request', {
    p_vacation_id: id,
  });

  if (error) {
    return apiErrorResponse(error, '/api/vacations/[id]/cancel');
  }

  return NextResponse.json({ vacation: data });
}
