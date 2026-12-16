import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import {
  TotemServiceError,
  setEmployeeTotemPinForUser,
} from '@/infrastructure/repositories/totem-repository';

const setPinSchema = z.object({
  pin: z.string().trim().regex(/^\d{6}$/, 'O PIN deve conter exatamente 6 dígitos numéricos.'),
  employeeId: z.string().uuid().nullable().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = setPinSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_PIN', message: 'O PIN do Totem deve conter exatamente 6 dígitos numéricos.' },
      { status: 400 },
    );
  }

  const scope = await activeWrite(
    undefined,
    parsed.data.employeeId ? { table: 'employees', id: parsed.data.employeeId } : undefined,
  );
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await setEmployeeTotemPinForUser(scope.supabase, {
      organizationId: scope.organizationId,
      employeeId: parsed.data.employeeId ?? null,
      pin: parsed.data.pin,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'PIN_ERROR', message: 'Erro ao definir PIN do Totem.' },
      { status: 500 },
    );
  }
}
