import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import {
  TotemServiceError,
  grantBiometricConsentForUser,
} from '@/infrastructure/repositories/totem-repository';

const grantConsentSchema = z.object({
  accepted: z.literal(true),
  employeeId: z.string().uuid().nullable().optional(),
});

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

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = grantConsentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'CONSENT_REQUIRED', message: 'É necessário aceitar explicitamente o termo LGPD.' },
      { status: 400 },
    );
  }

  const scope = await activeWrite(
    undefined,
    parsed.data.employeeId ? { table: 'employees', id: parsed.data.employeeId } : undefined,
  );
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await grantBiometricConsentForUser(scope.supabase, {
      organizationId: scope.organizationId,
      employeeId: parsed.data.employeeId ?? null,
      ipAddress: extractClientIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'CONSENT_ERROR', message: 'Erro ao registrar consentimento LGPD.' },
      { status: 500 },
    );
  }
}
