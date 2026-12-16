import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  TotemServiceError,
  registerKioskPunch,
} from '@/infrastructure/repositories/totem-repository';

const kioskPunchSchema = z.object({
  idempotencyKey: z.string().uuid(),
  cpf: z.string().trim().min(11).max(18),
  pin: z.string().trim().regex(/^\d{6}$/).optional(),
  embedding: z.array(z.number().finite()).min(64).max(2048).optional(),
  punchType: z.enum(['IN', 'BREAK_OUT', 'BREAK_IN', 'OUT']).nullable().optional(),
});

export async function POST(request: Request) {
  const rawDeviceKey = request.headers.get('x-totem-device-key')?.trim() ?? '';
  if (rawDeviceKey.length < 16) {
    return NextResponse.json(
      { code: 'TOTEM_KEY_REQUIRED', message: 'Dispositivo Totem não autenticado.' },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = kioskPunchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_INPUT', message: 'Dados inválidos para batida no Kiosk.' },
      { status: 400 },
    );
  }

  try {
    const receipt = await registerKioskPunch({
      rawDeviceKey,
      cpf: parsed.data.cpf,
      pin: parsed.data.pin,
      embedding: parsed.data.embedding,
      idempotencyKey: parsed.data.idempotencyKey,
      punchType: parsed.data.punchType ?? null,
    });
    return NextResponse.json({ receipt }, { status: 201 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'KIOSK_PUNCH_ERROR', message: 'Erro ao registrar ponto no Totem.' },
      { status: 500 },
    );
  }
}
