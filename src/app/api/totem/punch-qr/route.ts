import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseTotemQrPayload } from '@/domain/totem/totp';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import { effectiveVerificationMethods } from '@/domain/security/network-proof';
import {
  TotemServiceError,
  registerPunchViaTotemQr,
} from '@/infrastructure/repositories/totem-repository';

const punchQrSchema = z.object({
  idempotencyKey: z.string().uuid(),
  qrPayload: z.string().trim().optional(),
  deviceId: z.string().uuid().optional(),
  totpCode: z.string().trim().regex(/^\d{6}$/).optional(),
  punchType: z.enum(['IN', 'BREAK_OUT', 'BREAK_IN', 'OUT']).nullable().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = punchQrSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_INPUT', message: 'Dados do código do Totem inválidos.' },
      { status: 400 },
    );
  }

  let deviceId = parsed.data.deviceId;
  let totpCode = parsed.data.totpCode;

  if (parsed.data.qrPayload) {
    const decoded = parseTotemQrPayload(parsed.data.qrPayload);
    if (!decoded) {
      return NextResponse.json(
        {
          code: 'INVALID_QR_PAYLOAD',
          message: 'Payload do QR Code inválido. Formato esperado: neuroponto:totem:v1:<id>:<código>.',
        },
        { status: 400 },
      );
    }
    deviceId = decoded.deviceId;
    totpCode = decoded.code;
  }

  if (!deviceId || !totpCode) {
    return NextResponse.json(
      {
        code: 'MISSING_TOTEM_FIELDS',
        message: 'Informe o código QR completo ou o ID do Totem + código de 6 dígitos.',
      },
      { status: 400 },
    );
  }

  const scope = await activeWrite();
  if (scope instanceof NextResponse) return scope;

  const {
    data: { user },
  } = await scope.supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ code: 'UNAUTHORIZED', message: 'Sessão expirada.' }, { status: 401 });
  }

  // Política de verificação da filial (ou exceção do colaborador): o QR precisa estar entre os métodos.
  const { data: empRow } = await scope.supabase
    .from('employees')
    .select('geofence_mode_override, punch_verification_methods_override, branches!inner(geofence_mode, punch_verification_methods)')
    .eq('organization_id', scope.organizationId)
    .eq('user_id', user.id)
    .eq('active', true)
    .maybeSingle();
  if (empRow) {
    const branch = Array.isArray(empRow.branches) ? empRow.branches[0] : empRow.branches;
    const mode = (empRow.geofence_mode_override ?? branch?.geofence_mode ?? 'NONE') as 'STRICT' | 'AUDIT' | 'NONE';
    const methods = effectiveVerificationMethods(
      mode,
      branch?.punch_verification_methods,
      empRow.punch_verification_methods_override,
    );
    if (mode !== 'NONE' && !methods.includes('QR')) {
      return NextResponse.json(
        {
          code: 'QR_NOT_ALLOWED',
          message: 'Esta filial não aceita registro de ponto pelo QR Code do totem.',
        },
        { status: 403 },
      );
    }
  }

  try {
    const receipt = await registerPunchViaTotemQr(scope.supabase, {
      organizationId: scope.organizationId,
      userId: user.id,
      deviceId,
      totpCode,
      idempotencyKey: parsed.data.idempotencyKey,
      punchType: parsed.data.punchType ?? null,
    });
    return NextResponse.json({ receipt }, { status: 201 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'TOTEM_PUNCH_ERROR', message: 'Erro ao registrar ponto via QR do Totem.' },
      { status: 500 },
    );
  }
}
