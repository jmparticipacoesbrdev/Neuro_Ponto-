import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { activeWrite } from '@/infrastructure/repositories/active-write';

const remindSchema = z.object({
  referenceMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = remindSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ message: 'Competência ou escopo inválido.' }, { status: 400 });
  }

  const scope = await activeWrite();
  if (scope instanceof NextResponse) return scope;

  const { data, error } = await scope.supabase.rpc('create_notice', {
    p_organization_id: scope.organizationId,
    p_title: `Assinatura pendente — Espelho de Ponto ${parsed.data.referenceMonth}`,
    p_body: `Seu espelho de ponto da competência ${parsed.data.referenceMonth} já está fechado e disponível em Espelho (/espelho). Por favor, confira seus registros e conclua a assinatura eletrônica por CPF.`,
    p_priority: 'IMPORTANT',
    p_requires_ack: true,
    p_company_id: parsed.data.companyId ?? undefined,
    p_branch_id: parsed.data.branchId ?? undefined,
  });

  if (error) {
    return apiErrorResponse(error, '/api/approvals/remind-unsigned', {
      FORBIDDEN: { message: 'Sem permissão para enviar lembretes.' },
    });
  }

  return NextResponse.json({ notice: data }, { status: 201 });
}
