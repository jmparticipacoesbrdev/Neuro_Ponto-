import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ACTIVE_ORG_COOKIE } from '@/infrastructure/repositories/session-context';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { isSecureRequest } from '@/lib/cookie-security';

const bodySchema = z.object({
  organizationId: z.string().uuid(),
});

export async function POST(request: Request) {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON invalido.' }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ message: 'organizationId invalido.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });
  }

  // Valida via RLS que o usuario realmente e membro ativo dessa organizacao
  const { data: membership, error } = await supabase
    .from('organization_members')
    .select('organization_id')
    .eq('organization_id', parsed.data.organizationId)
    .eq('user_id', user.id)
    .eq('active', true)
    .maybeSingle();

  if (error) {
    // A02-03: falha de leitura não é recusa; o cliente mantém a organização confirmada.
    return NextResponse.json({ message: 'Não foi possível validar a organização. Tente novamente.' }, { status: 503 });
  }
  if (!membership) {
    return NextResponse.json({ message: 'Organização não autorizada ou acesso suspenso.' }, { status: 403 });
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set(ACTIVE_ORG_COOKIE, parsed.data.organizationId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request.headers, new URL(request.url).protocol),
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  return response;
}
