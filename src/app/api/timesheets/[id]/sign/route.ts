import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const signSchema = z.object({
  cpfConfirmation: z.string().trim().min(11).max(18),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ message: 'ID de espelho invalido.' }, { status: 400 });
  }

  const parsed = signSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Informe seu CPF para confirmar a assinatura.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });
  }

  const forwardedFor = request.headers.get('x-forwarded-for');
  const rawIp = forwardedFor?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || undefined;
  const userAgent = request.headers.get('user-agent') || undefined;

  const { data, error } = await supabase.rpc('sign_monthly_timesheet', {
    p_timesheet_id: id,
    p_cpf_confirmation: parsed.data.cpfConfirmation,
    p_ip_address: rawIp,
    p_user_agent: userAgent,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'SIGN_ERROR';
    if (code === 'CPF_MISMATCH') {
      return NextResponse.json(
        { code, message: 'CPF informado nao confere com seu cadastro.' },
        { status: 403 },
      );
    }
    if (code === 'FORBIDDEN') {
      return NextResponse.json(
        { code, message: 'Apenas o proprio colaborador pode assinar seu espelho.' },
        { status: 403 },
      );
    }
    if (code === 'ALREADY_SIGNED') {
      return NextResponse.json({ code, message: 'Espelho ja assinado.' }, { status: 409 });
    }
    return NextResponse.json({ code, message: error.message }, { status: 422 });
  }

  return NextResponse.json({ signature: data });
}
