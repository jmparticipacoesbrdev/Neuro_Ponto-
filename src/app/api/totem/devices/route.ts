import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import {
  TotemServiceError,
  createTotemDeviceForOrg,
  revokeTotemDeviceForOrg,
} from '@/infrastructure/repositories/totem-repository';

const createDeviceSchema = z.object({
  branchId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  totpStepSeconds: z.union([z.literal(15), z.literal(30)]).default(30),
});

const revokeDeviceSchema = z.object({
  deviceId: z.string().uuid(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = createDeviceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_INPUT', message: 'Dados do Totem inválidos.', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  // A03-03: filial de outra organização responde igual a uma inexistente.
  const scope = await activeWrite(undefined, { table: 'branches', id: parsed.data.branchId });
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await createTotemDeviceForOrg(scope.supabase, parsed.data);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'TOTEM_CREATE_ERROR', message: 'Erro ao criar dispositivo Totem.' },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = revokeDeviceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_INPUT', message: 'ID do Totem inválido.' },
      { status: 400 },
    );
  }

  // A03-03: totem de outra organização responde igual a um inexistente.
  const scope = await activeWrite(undefined, { table: 'totem_devices', id: parsed.data.deviceId });
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await revokeTotemDeviceForOrg(scope.supabase, parsed.data.deviceId);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'TOTEM_REVOKE_ERROR', message: 'Erro ao revogar dispositivo Totem.' },
      { status: 500 },
    );
  }
}
