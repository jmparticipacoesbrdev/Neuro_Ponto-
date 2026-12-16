import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import {
  TotemServiceError,
  revokeBiometricConsentForUser,
} from '@/infrastructure/repositories/totem-repository';

const revokeConsentSchema = z.object({
  reason: z.string().trim().max(300).optional(),
  employeeId: z.string().uuid().nullable().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const parsed = revokeConsentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ code: 'INVALID_INPUT', message: 'Dados inválidos.' }, { status: 400 });
  }

  const scope = await activeWrite(
    undefined,
    parsed.data.employeeId ? { table: 'employees', id: parsed.data.employeeId } : undefined,
  );
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await revokeBiometricConsentForUser(scope.supabase, {
      organizationId: scope.organizationId,
      employeeId: parsed.data.employeeId ?? null,
      reason: parsed.data.reason ?? null,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'REVOKE_ERROR', message: 'Erro ao revogar consentimento biométrico.' },
      { status: 500 },
    );
  }
}
