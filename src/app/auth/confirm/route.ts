import { NextResponse } from 'next/server';
import type { EmailOtpType } from '@supabase/supabase-js';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

// A02-01: retorno do link de confirmação de e-mail. Aceita o fluxo PKCE (`code`, padrão do
// Supabase) e o modelo com `token_hash` + `type`. Só redireciona para caminhos internos da
// lista fixa; qualquer outro destino (inclusive URL externa) cai em /ativar.
const ALLOWED_NEXT = new Set(['/ativar', '/ponto']);
const ALLOWED_TYPES = new Set<EmailOtpType>(['signup', 'email']);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const requested = url.searchParams.get('next') ?? '';
  const next = ALLOWED_NEXT.has(requested) ? requested : '/ativar';
  const code = url.searchParams.get('code');
  const tokenHash = url.searchParams.get('token_hash');
  const type = url.searchParams.get('type') as EmailOtpType | null;

  let confirmed = false;
  try {
    const supabase = await createSupabaseServerClient();
    if (code) {
      confirmed = !(await supabase.auth.exchangeCodeForSession(code)).error;
    } else if (tokenHash && type && ALLOWED_TYPES.has(type)) {
      confirmed = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
    }
  } catch {
    confirmed = false;
  }

  // Location relativo: o destino nunca depende de Host/X-Forwarded-Host (RFC 9110 §10.2.2).
  return new NextResponse(null, {
    status: 303,
    headers: { Location: confirmed ? next : '/login?erro=confirmacao', 'Cache-Control': 'no-store' },
  });
}
