import { NextResponse } from 'next/server';
import { activeWrite } from '@/infrastructure/repositories/active-write';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractClientIp(request: Request): string | null {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) {
    const first = fwd.split(',')[0]?.trim();
    if (first && /^[0-9a-fA-F:.]+$/.test(first)) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp && /^[0-9a-fA-F:.]+$/.test(realIp)) return realIp;
  return null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ code: 'INVALID_ID', message: 'ID do aviso inválido.' }, { status: 400 });
  }

  const scope = await activeWrite();
  if (scope instanceof NextResponse) return scope;

  const { data, error } = await scope.supabase.rpc('acknowledge_notice', {
    p_notice_id: id,
    p_ip_address: extractClientIp(request) ?? undefined,
    p_user_agent: request.headers.get('user-agent') ?? undefined,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'NOTICE_ACK_ERROR';
    const status =
      code === 'NOTICE_OUT_OF_SCOPE' || code === 'FORBIDDEN'
        ? 403
        : code === 'NOTICE_NOT_AVAILABLE'
          ? 404
          : 400;
    return NextResponse.json({ code, message: error.message }, { status });
  }

  return NextResponse.json({ acknowledgment: data }, { status: 201 });
}
