import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import {
  TotemServiceError,
  releaseKioskLockoutForOrg,
} from '@/infrastructure/repositories/totem-repository';

const releaseSchema = z.object({
  scope: z.enum(['EMPLOYEE', 'DEVICE']),
  subjectId: z.string().uuid(),
  reason: z.string().trim().min(3).max(300),
});

// Liberação de bloqueio do kiosk pelo RH. Autorização (owner/admin/hr) e trilha
// imutável ficam na RPC release_kiosk_lockout; aqui só validamos a entrada.
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = releaseSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_INPUT', message: 'Informe o bloqueio e um motivo (3 a 300 caracteres).' },
      { status: 400 },
    );
  }

  const scope = await activeWrite();
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await releaseKioskLockoutForOrg(scope.supabase, {
      organizationId: scope.organizationId,
      ...parsed.data,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'UNLOCK_ERROR', message: 'Erro ao liberar o bloqueio do kiosk.' },
      { status: 500 },
    );
  }
}
