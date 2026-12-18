import 'server-only';
import { NextResponse } from 'next/server';
import { getSessionContext } from './session-context';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

type Target = {
  table:
    | 'employees' | 'vacation_requests' | 'punch_adjustments' | 'monthly_timesheets'
    | 'notices' | 'totem_devices' | 'branches' | 'on_call_shifts' | 'holidays';
  id: string;
};

// A03-03: recurso de outra organização e ID inexistente recebem a mesma resposta (sem
// revelar que o registro existe).
export function recordUnavailable() {
  return NextResponse.json({ code: 'NOT_FOUND', message: 'Registro indisponível.' }, { status: 404 });
}

// The UI selects a tenant. RLS and the RPC still decide authorization.
export async function activeWrite(requestedOrg?: string | null, target?: Target) {
  const session = await getSessionContext();
  if (!session) {
    return NextResponse.json({ code: 'UNAUTHORIZED', message: 'Sessão expirada.' }, { status: 401 });
  }
  // A02-04: sem organização ativa por escolha pendente ou troca em outra aba, nada é gravado.
  if (session.orgSelection === 'ORG_CHANGED') {
    return NextResponse.json(
      { code: 'ORG_CHANGED', message: 'A organização ativa mudou em outra aba. Recarregue a página.' },
      { status: 409 },
    );
  }
  if (session.orgSelection) {
    return NextResponse.json(
      { code: 'ORG_SELECTION_REQUIRED', message: 'Selecione a organização antes de continuar.' },
      { status: 409 },
    );
  }
  const organizationId = session.activeOrg?.organizationId;
  if (!organizationId || (requestedOrg && requestedOrg !== organizationId)) {
    return NextResponse.json({ code: 'ORG_MISMATCH', message: 'Confira a organização ativa.' }, { status: 403 });
  }
  const supabase = await createSupabaseServerClient();
  if (target) {
    const { data, error } = await supabase.from(target.table).select('id')
      .eq('organization_id', organizationId).eq('id', target.id).maybeSingle();
    if (error) return NextResponse.json({ message: 'Falha ao validar o registro.' }, { status: 503 });
    if (!data) return recordUnavailable();
  }
  return { supabase, organizationId };
}
