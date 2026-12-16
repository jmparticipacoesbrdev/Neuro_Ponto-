import 'server-only';
import { NextResponse } from 'next/server';
import { getSessionContext } from './session-context';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

type Target = {
  table: 'employees' | 'vacation_requests' | 'punch_adjustments' | 'monthly_timesheets';
  id: string;
};

// The UI selects a tenant. RLS and the RPC still decide authorization.
export async function activeWrite(requestedOrg?: string | null, target?: Target) {
  const session = await getSessionContext();
  if (!session) {
    return NextResponse.json({ code: 'UNAUTHORIZED', message: 'Sessão expirada.' }, { status: 401 });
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
    if (!data) return NextResponse.json({ message: 'Registro indisponível.' }, { status: 404 });
  }
  return { supabase, organizationId };
}
