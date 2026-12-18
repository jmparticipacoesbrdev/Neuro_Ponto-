import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import { clientIp } from '@/infrastructure/security/client-ip';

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

  const scope = await activeWrite(undefined, { table: 'monthly_timesheets', id });
  if (scope instanceof NextResponse) return scope;
  const { supabase } = scope;

  // A04-04: evidência da assinatura com o IP conforme TRUSTED_PROXY_COUNT (não forjável).
  const rawIp = clientIp(request.headers) ?? undefined;
  const userAgent = request.headers.get('user-agent') || undefined;

  const { data, error } = await supabase.rpc('sign_monthly_timesheet', {
    p_timesheet_id: id,
    p_cpf_confirmation: parsed.data.cpfConfirmation,
    p_ip_address: rawIp,
    p_user_agent: userAgent,
  });

  if (error) {
    return apiErrorResponse(error, '/api/timesheets/[id]/sign', {
      CPF_MISMATCH: { message: 'CPF informado não confere com seu cadastro.' },
      FORBIDDEN: { message: 'Apenas o próprio colaborador pode assinar seu espelho.' },
    });
  }

  return NextResponse.json({ signature: data });
}
