import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import { clientIp } from '@/infrastructure/security/client-ip';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ code: 'INVALID_ID', message: 'ID do aviso inválido.' }, { status: 400 });
  }

  // A03-03: aviso fora do alcance (outra organização, empresa ou filial) responde igual a um
  // inexistente; a RLS do mural decide o que o colaborador enxerga.
  const scope = await activeWrite(undefined, { table: 'notices', id });
  if (scope instanceof NextResponse) return scope;

  const { data, error } = await scope.supabase.rpc('acknowledge_notice', {
    p_notice_id: id,
    p_ip_address: clientIp(request.headers) ?? undefined,
    p_user_agent: request.headers.get('user-agent') ?? undefined,
  });

  if (error) {
    return apiErrorResponse(error, '/api/notices/[id]/ack', {
      NOTICE_NOT_AVAILABLE: { status: 404 },
    });
  }

  return NextResponse.json({ acknowledgment: data }, { status: 201 });
}
