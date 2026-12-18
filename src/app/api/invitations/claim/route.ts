import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import {
  clientIpKey,
  consumeRateLimit,
  rateLimitedResponse,
} from '@/infrastructure/security/rate-limit-guard';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const claimSchema = z.object({
  token: z.string().trim().min(10),
  cpf: z.string().trim().min(11).max(18),
});

export async function POST(request: Request) {
  // Rate limit persistente antes de qualquer validação (por IP).
  const ipDecision = await consumeRateLimit('invitation_claim:ip', [clientIpKey(request.headers)]);
  if (!ipDecision.allowed) return rateLimitedResponse(ipDecision);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON invalido.' }, { status: 400 });
  }

  const parsed = claimSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ message: 'Informe token e CPF validos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json(
      { code: 'UNAUTHORIZED', message: 'Crie ou acesse sua conta antes de ativar o convite.' },
      { status: 401 },
    );
  }

  const userDecision = await consumeRateLimit('invitation_claim:user', [user.id]);
  if (!userDecision.allowed) return rateLimitedResponse(userDecision);

  const { data, error } = await supabase.rpc('claim_employee_invitation', {
    p_token: parsed.data.token,
    p_cpf: parsed.data.cpf,
  });

  if (error) {
    return apiErrorResponse(error, '/api/invitations/claim');
  }

  return NextResponse.json({ linked: data });
}
