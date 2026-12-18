import { getServerEnv } from '@/infrastructure/config/env';
import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';
import { verifiedClosureArgs } from '@/domain/timesheet/closure-proof';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const closeSchema = z.object({
  employeeId: z.string().uuid(),
  referenceMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao para fechar espelho.' }, { status: 403 });
  }

  const parsed = closeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Parametros de fechamento invalidos.' }, { status: 400 });
  }

  // Recalcula integralmente no servidor a partir dos fatos do banco (nunca confia em totais do cliente)
  let closure;
  try {
    closure = await buildEmployeeMonthClosure(
      session.activeOrg.organizationId,
      parsed.data.employeeId,
      parsed.data.referenceMonth,
    );
  } catch {
    return NextResponse.json(
      { code: 'CLOSURE_UNAVAILABLE', message: 'Não foi possível conferir os dados. Fechamento cancelado.' },
      { status: 503 },
    );
  }

  if (!closure) {
    return NextResponse.json({ message: 'Colaborador nao encontrado.' }, { status: 404 });
  }

  if (!closure.periodEnded) {
    return NextResponse.json(
      { code: 'PERIOD_OPEN', message: 'Aguarde o fim da janela de jornada da competência.' },
      { status: 409 },
    );
  }

  if (closure.pendingAdjustmentsCount > 0) {
    return NextResponse.json(
      {
        code: 'PENDING_ADJUSTMENTS_EXIST',
        message: `Existem ${closure.pendingAdjustmentsCount} ajuste(s) pendente(s) no periodo. Aprove ou rejeite antes de fechar.`,
      },
      { status: 409 },
    );
  }

  // D5: batida fora do contrato exige decisão do RH (desconsiderar por ajuste) antes do fechamento.
  const outside = closure.monthly.days.filter((d) => d.flags.includes('PUNCH_OUTSIDE_EMPLOYMENT'));
  if (outside.length > 0) {
    return NextResponse.json(
      {
        code: 'PUNCH_OUTSIDE_EMPLOYMENT',
        message: `Há batidas fora do período do contrato (${outside.map((d) => d.shiftDate).join(', ')}). Desconsidere-as por ajuste antes de fechar.`,
      },
      { status: 409 },
    );
  }

  let key: string;
  try {
    key = getServerEnv().closureHmacKey;
  } catch {
    return NextResponse.json({ message: 'Fechamento sem chave de verificação.' }, { status: 503 });
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc('close_monthly_timesheet', verifiedClosureArgs({
    organizationId: closure.organizationId,
    companyId: closure.companyId,
    employeeId: closure.employeeId,
    referenceMonth: closure.referenceMonth,
    snapshot: closure.snapshotJson,
    totals: closure.totalsJson,
  }, session.userId, key));

  if (error) {
    return apiErrorResponse(error, '/api/timesheets/close', {
      DUPLICATE: { message: 'Este mês já foi fechado para este colaborador.' },
    });
  }

  return NextResponse.json({ timesheet: data }, { status: 201 });
}
