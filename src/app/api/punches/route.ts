import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { domainErrorCode } from '@/lib/api-errors';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import { getServerEnv } from '@/infrastructure/config/env';
import { clientIp } from '@/infrastructure/security/client-ip';
import {
  describeMethods,
  parseMethodsFromDbMessage,
  signPunchNetworkProof,
} from '@/domain/security/network-proof';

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

function geofenceDistances(message: string): string | null {
  const match = /distance=(\d+(?:\.\d+)?)m effective=(\d+(?:\.\d+)?)m radius=(\d+(?:\.\d+)?)m/.exec(message);
  if (!match) return null;
  const [distance, effective, radius] = match.slice(1).map((n) => Math.round(Number(n)));
  return `distância ${distance} m, efetiva ${effective} m, raio ${radius} m`;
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
  const scope = await activeWrite(input.organizationId);
  if (scope instanceof NextResponse) return scope;
  const { supabase, organizationId } = scope;

  // Politica de canais por filial (Fase 5C): valida se o canal (WEB/MOBILE/TOTEM) esta liberado
  const user = supabase.auth?.getUser
    ? (await supabase.auth.getUser()).data.user
    : null;
  if (user) {
    const empQuery = supabase
      .from('employees')
      .select('id, branches!inner(allowed_punch_channels)')
      .eq('organization_id', organizationId)
      .eq('active', true);
    const { data: empRow } = input.employeeId
      ? await empQuery.eq('id', input.employeeId).maybeSingle()
      : await empQuery.eq('user_id', user.id).maybeSingle();

    if (empRow) {
      const branch = Array.isArray(empRow.branches) ? empRow.branches[0] : empRow.branches;
      const allowed = branch?.allowed_punch_channels ?? ['WEB', 'MOBILE', 'TOTEM'];
      if (!allowed.includes(input.source)) {
        return NextResponse.json(
          {
            code: 'CHANNEL_NOT_ALLOWED',
            message:
              'Esta filial não permite registro de ponto por este canal. Utilize um canal autorizado (ex.: Totem).',
          },
          { status: 403 },
        );
      }
    }
  }

  // Método NETWORK: o servidor atesta o IP de origem com prova HMAC conferida pelo banco.
  // Sem usuário, IP identificável ou chave, a batida segue sem o atestado (GPS/QR continuam valendo).
  let networkArgs: { p_client_ip?: string; p_network_proof?: string } = {};
  const ip = user ? clientIp(request.headers) : null;
  if (user && ip) {
    try {
      networkArgs = {
        p_client_ip: ip,
        p_network_proof: signPunchNetworkProof(user.id, input.idempotencyKey, ip, getServerEnv().closureHmacKey),
      };
    } catch {
      networkArgs = {};
    }
  }

  const { data, error } = await supabase.rpc('register_punch', {
    p_idempotency_key: input.idempotencyKey,
    p_source: input.source,
    p_punch_type: input.punchType ?? undefined,
    p_organization_id: organizationId,
    p_employee_id: input.employeeId ?? undefined,
    p_latitude: input.latitude ?? undefined,
    p_longitude: input.longitude ?? undefined,
    p_accuracy_meters: input.accuracyMeters ?? undefined,
    p_client_recorded_at: input.clientRecordedAt ?? undefined,
    ...networkArgs,
  });

  if (error) {
    const code = domainErrorCode(error);

    if (code === 'LOCATION_REQUIRED' || code === 'OUT_OF_GEOFENCE') {
      // Log auditavel da tentativa recusada no modo STRICT usando a sessao do proprio usuario (nunca service_role)
      await supabase.rpc('log_rejected_punch_attempt', {
        p_source: input.source,
        p_organization_id: organizationId,
        p_employee_id: input.employeeId ?? undefined,
        p_latitude: input.latitude ?? undefined,
        p_longitude: input.longitude ?? undefined,
        p_accuracy_meters: input.accuracyMeters ?? undefined,
      });
    }

    // A04-01: só números saem da mensagem do banco; o texto é montado aqui.
    const distances = code === 'OUT_OF_GEOFENCE' ? geofenceDistances(error.message) : null;
    const methods = code === 'LOCATION_NOT_VERIFIED' ? parseMethodsFromDbMessage(error.message) : [];
    return apiErrorResponse(error, '/api/punches', {
      ...(distances ? { OUT_OF_GEOFENCE: { message: `Fora da cerca eletrônica permitida (${distances}).` } } : {}),
      ...(methods.length > 0
        ? {
            LOCATION_NOT_VERIFIED: {
              message: `Não foi possível comprovar o local da batida. Esta filial aceita: ${describeMethods(methods)}.`,
            },
          }
        : {}),
      EMPLOYEE_INACTIVE: { message: 'Nenhum perfil ativo de colaborador encontrado para este usuário.' },
      UNAUTHORIZED: { message: 'Usuário não autenticado.' },
    });
  }

  return NextResponse.json({ receipt: data }, { status: 201 });
}
