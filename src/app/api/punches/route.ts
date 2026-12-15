import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const registerPunchSchema = z.object({
  idempotencyKey: z.string().uuid(),
  source: z.enum(['WEB', 'MOBILE', 'TOTEM']).default('WEB'),
  punchType: z.enum(['IN', 'BREAK_OUT', 'BREAK_IN', 'OUT']).nullable().optional(),
  organizationId: z.string().uuid().nullable().optional(),
  employeeId: z.string().uuid().nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  accuracyMeters: z.number().min(0).nullable().optional(),
  clientRecordedAt: z.string().datetime().nullable().optional(),
});

function extractErrorCode(message: string): string {
  const prefix = message.split(':')[0]?.trim() ?? '';
  return prefix;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { code: 'INVALID_JSON', message: 'Corpo da requisicao invalido.' },
      { status: 400 },
    );
  }

  const parsed = registerPunchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: 'INVALID_INPUT',
        message: 'Dados da batida invalidos.',
        details: parsed.error.flatten(),
      },
      { status: 400 },
    );
  }

  const input = parsed.data;
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json(
      { code: 'UNAUTHORIZED', message: 'Sessao expirada. Faca login novamente.' },
      { status: 401 },
    );
  }

  const { data, error } = await supabase.rpc('register_punch', {
    p_idempotency_key: input.idempotencyKey,
    p_source: input.source,
    p_punch_type: input.punchType ?? undefined,
    p_organization_id: input.organizationId ?? undefined,
    p_employee_id: input.employeeId ?? undefined,
    p_latitude: input.latitude ?? undefined,
    p_longitude: input.longitude ?? undefined,
    p_accuracy_meters: input.accuracyMeters ?? undefined,
    p_client_recorded_at: input.clientRecordedAt ?? undefined,
  });

  if (error) {
    const code = extractErrorCode(error.message);

    if (code === 'LOCATION_REQUIRED' || code === 'OUT_OF_GEOFENCE') {
      // Log auditavel da tentativa recusada no modo STRICT usando a sessao do proprio usuario (nunca service_role)
      await supabase.rpc('log_rejected_punch_attempt', {
        p_source: input.source,
        p_organization_id: input.organizationId ?? undefined,
        p_employee_id: input.employeeId ?? undefined,
        p_latitude: input.latitude ?? undefined,
        p_longitude: input.longitude ?? undefined,
        p_accuracy_meters: input.accuracyMeters ?? undefined,
      });

      const friendly =
        code === 'LOCATION_REQUIRED'
          ? 'Localizacao obrigatoria pela politica da filial. Ative o GPS para registrar o ponto.'
          : `Fora da cerca eletronica permitida (${error.message.replace('OUT_OF_GEOFENCE:', '').trim()}).`;

      return NextResponse.json({ code, message: friendly }, { status: 422 });
    }

    if (code === 'PUNCH_TOO_SOON') {
      return NextResponse.json(
        {
          code,
          message: 'Aguarde pelo menos 60 segundos entre batidas consecutivas.',
        },
        { status: 429 },
      );
    }

    if (code === 'AMBIGUOUS_EMPLOYMENT') {
      return NextResponse.json(
        {
          code,
          message:
            'Multiplos vinculos ativos encontrados. Selecione a organizacao antes de bater o ponto.',
        },
        { status: 409 },
      );
    }

    if (code === 'EMPLOYEE_INACTIVE') {
      return NextResponse.json(
        {
          code,
          message: 'Nenhum perfil ativo de colaborador encontrado para este usuario.',
        },
        { status: 403 },
      );
    }

    if (code === 'UNAUTHORIZED') {
      return NextResponse.json(
        { code, message: 'Usuario nao autenticado.' },
        { status: 401 },
      );
    }

    return NextResponse.json(
      { code: code || 'PUNCH_ERROR', message: error.message },
      { status: 400 },
    );
  }

  return NextResponse.json({ receipt: data }, { status: 201 });
}
