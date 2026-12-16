import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  TotemServiceError,
  registerKioskPunch,
} from '@/infrastructure/repositories/totem-repository';
import {
  clientIpKey,
  consumeRateLimit,
  rateLimitedResponse,
} from '@/infrastructure/security/rate-limit-guard';

const kioskPunchSchema = z.object({
  idempotencyKey: z.string().uuid(),
  cpf: z.string().trim().min(11).max(18),
  pin: z.string().trim().regex(/^\d{6}$/).optional(),
  embedding: z.array(z.number().finite()).min(64).max(2048).optional(),
  punchType: z.enum(['IN', 'BREAK_OUT', 'BREAK_IN', 'OUT']).nullable().optional(),
});

export async function POST(request: Request) {
  const rawDeviceKey = request.headers.get('x-totem-device-key')?.trim() ?? '';

  // Rate limit persistente antes de qualquer validação: por IP e por dispositivo.
  const firstChecks = await Promise.all([
    consumeRateLimit('kiosk_punch:ip', [clientIpKey(request.headers)]),
    ...(rawDeviceKey.length >= 16 ? [consumeRateLimit('kiosk_punch:device', [rawDeviceKey])] : []),
  ]);
  const blocked = firstChecks.find((decision) => !decision.allowed);
  if (blocked) return rateLimitedResponse(blocked);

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

  // Anti força bruta de PIN/biometria no mesmo CPF e dispositivo (10 a cada 15 min; o bloqueio
  // do banco após 5 falhas, desbloqueável pelo RH, atua antes).
  const cpfDecision = await consumeRateLimit('kiosk_punch:cpf', [
    rawDeviceKey,
    parsed.data.cpf.replace(/\D/g, ''),
  ]);
  if (!cpfDecision.allowed) return rateLimitedResponse(cpfDecision);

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
