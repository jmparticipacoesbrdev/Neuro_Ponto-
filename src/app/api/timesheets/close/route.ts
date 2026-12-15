import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { buildEmployeeMonthClosure } from '@/infrastructure/repositories/timesheets-repository';
import type { Json } from '@/infrastructure/supabase/database.types';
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
  const closure = await buildEmployeeMonthClosure(
    session.activeOrg.organizationId,
    parsed.data.employeeId,
    parsed.data.referenceMonth,
  );

  if (!closure) {
    return NextResponse.json({ message: 'Colaborador nao encontrado.' }, { status: 404 });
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

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc('close_monthly_timesheet', {
    p_employee_id: closure.employeeId,
    p_reference_month: closure.referenceMonth,
    p_period_start: closure.periodStart,
    p_period_end: closure.periodEnd,
    p_snapshot_json: closure.snapshotJson as Json,
    p_totals_json: closure.totalsJson as Json,
    p_timesheet_hash: closure.timesheetHash,
    p_bank_entries_json: closure.bankEntriesJson as Json,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'CLOSE_ERROR';
    if (error.code === '23505') {
      return NextResponse.json(
        { code: 'ALREADY_CLOSED', message: 'Este mes ja foi fechado para este colaborador.' },
        { status: 409 },
      );
    }
    if (code === 'PENDING_ADJUSTMENTS_EXIST') {
      return NextResponse.json({ code, message: error.message }, { status: 409 });
    }
    return NextResponse.json({ code, message: error.message }, { status: 422 });
  }

  return NextResponse.json({ timesheet: data }, { status: 201 });
}
