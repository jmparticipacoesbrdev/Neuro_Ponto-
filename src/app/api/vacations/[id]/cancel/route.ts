import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ message: 'ID invalido.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });

  const { data, error } = await supabase.rpc('cancel_vacation_request', {
    p_vacation_id: id,
  });

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 422 });
  }

  return NextResponse.json({ vacation: data });
}
