import { NextResponse } from 'next/server';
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
    const code = error.message.split(':')[0]?.trim() ?? 'CLAIM_ERROR';
    const messages: Record<string, { status: number; message: string }> = {
      CPF_MISMATCH: { status: 403, message: 'CPF nao confere com o cadastro do convite.' },
      INVITATION_INVALID: { status: 404, message: 'Convite nao encontrado.' },
      INVITATION_REVOKED: { status: 410, message: 'Este convite foi revogado pelo RH.' },
      INVITATION_EXPIRED: { status: 410, message: 'Este convite expirou. Solicite um novo ao RH.' },
      INVITATION_ALREADY_CLAIMED: { status: 409, message: 'Este convite ja foi utilizado.' },
      EMPLOYEE_ALREADY_LINKED: { status: 409, message: 'Este colaborador ja possui conta vinculada.' },
    };
    const mapped = messages[code];
    return NextResponse.json(
      { code, message: mapped?.message ?? error.message },
      { status: mapped?.status ?? 422 },
    );
  }

  return NextResponse.json({ linked: data });
}
