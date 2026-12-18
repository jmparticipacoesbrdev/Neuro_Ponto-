import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import { z } from 'zod';
import type { Json } from '@/infrastructure/supabase/database.types';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { recordUnavailable } from '@/infrastructure/repositories/active-write';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const createScheduleSchema = z.object({
  name: z.string().trim().min(2),
  scheduleType: z.enum(['5x2', '6x1', '12x36', 'flexible']),
  dailyExpectedMinutes: z.number().int().min(1).max(1440),
  breakMinutes: z.number().int().min(0).max(240).default(60),
  // A08-02: horário de referência obrigatório em todas as escalas (registro 04 do AEJ).
  entryTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/),
  exitTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/),
  tolerancePerPunchMinutes: z.number().int().min(0).max(15).default(5),
  toleranceDailyMinutes: z.number().int().min(0).max(30).default(10),
  config: z.record(z.unknown()).default({}),
});

const patchScheduleSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).optional(),
  active: z.boolean().optional(),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = createScheduleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { message: 'Dados de escala inválidos. Informe entrada e saída (horário de referência).' },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('work_schedules')
    .insert({
      organization_id: session.activeOrg.organizationId,
      name: parsed.data.name,
      schedule_type: parsed.data.scheduleType,
      daily_expected_minutes: parsed.data.dailyExpectedMinutes,
      break_minutes: parsed.data.breakMinutes,
      entry_time: parsed.data.entryTime,
      exit_time: parsed.data.exitTime,
      tolerance_per_punch_minutes: parsed.data.tolerancePerPunchMinutes,
      tolerance_daily_minutes: parsed.data.toleranceDailyMinutes,
      config: parsed.data.config as NonNullable<Json>,
    })
    .select('*')
    .single();

  if (error) {
    return apiErrorResponse(error, '/api/admin/schedules');
  }

  return NextResponse.json({ schedule: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = patchScheduleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('work_schedules')
    .update({
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
    })
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId)
    .select('*')
    .maybeSingle();

  if (error) {
    return apiErrorResponse(error, '/api/admin/schedules');
  }

  // A03-03: nenhuma linha (outra organização ou ID inexistente) → mesmo 404, nunca 500.
  if (!data) return recordUnavailable();

  return NextResponse.json({ schedule: data });
}
