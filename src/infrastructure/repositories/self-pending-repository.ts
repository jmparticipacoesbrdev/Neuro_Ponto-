import 'server-only';
import { cache } from 'react';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { getSelfNoticesForEmployee } from './notices-repository';

/** O que espera uma ação do próprio colaborador: folhas por assinar e avisos por confirmar. */
export const getSelfPendingActionsCount = cache(async (organizationId: string, userId: string): Promise<number> => {
  const supabase = await createSupabaseServerClient();
  const { data: employee } = await supabase
    .from('employees')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .eq('active', true)
    .maybeSingle();
  if (!employee) return 0;

  const [notices, unsigned] = await Promise.all([
    getSelfNoticesForEmployee(organizationId, employee.id),
    supabase
      .from('monthly_timesheets')
      .select('id', { count: 'exact', head: true })
      .eq('employee_id', employee.id)
      .eq('status', 'CLOSED'),
  ]);
  return notices.filter((n) => n.requiresAck && !n.acknowledged).length + (unsigned.count ?? 0);
});
