import 'server-only';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export type NoticePriority = 'INFO' | 'IMPORTANT' | 'URGENT';

export interface PanelNoticeItemDTO {
  id: string;
  title: string;
  body: string;
  priority: NoticePriority;
  requiresAck: boolean;
  active: boolean;
  scopeLabel: string;
  publishedAt: string;
  expiresAt: string | null;
  targetCount: number;
  acknowledgedCount: number;
  acknowledgedEmployees: Array<{
    employeeId: string;
    fullName: string;
    acknowledgedAt: string;
  }>;
  pendingEmployees: Array<{
    employeeId: string;
    fullName: string;
  }>;
}

export interface PanelNoticesPageData {
  notices: PanelNoticeItemDTO[];
  companies: Array<{ id: string; name: string }>;
  branches: Array<{ id: string; companyId: string; name: string; companyName: string }>;
}

export interface SelfNoticeItemDTO {
  id: string;
  title: string;
  body: string;
  priority: NoticePriority;
  requiresAck: boolean;
  publishedAt: string;
  expiresAt: string | null;
  acknowledged: boolean;
  acknowledgedAt: string | null;
}

export async function getPanelNoticesData(organizationId: string): Promise<PanelNoticesPageData> {
  const supabase = await createSupabaseServerClient();

  const [noticesRes, acksRes, employeesRes, companiesRes, branchesRes] = await Promise.all([
    supabase
      .from('notices')
      .select(
        'id, company_id, branch_id, title, body, priority, requires_ack, active, published_at, expires_at',
      )
      .eq('organization_id', organizationId)
      .order('published_at', { ascending: false })
      .limit(100),
    supabase
      .from('notice_acknowledgments')
      .select('notice_id, employee_id, acknowledged_at')
      .eq('organization_id', organizationId),
    supabase
      .from('employees')
      .select('id, full_name, company_id, branch_id')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('full_name', { ascending: true }),
    supabase
      .from('companies')
      .select('id, legal_name, trade_name')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('legal_name', { ascending: true }),
    supabase
      .from('branches')
      .select('id, company_id, name, companies(legal_name, trade_name)')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('name', { ascending: true }),
  ]);

  const companies = (companiesRes.data ?? []).map((c) => ({
    id: c.id,
    name: c.trade_name || c.legal_name,
  }));
  const companyNameById = new Map(companies.map((c) => [c.id, c.name]));

  const branches = (branchesRes.data ?? []).map((b) => {
    const comp = Array.isArray(b.companies) ? b.companies[0] : b.companies;
    return {
      id: b.id,
      companyId: b.company_id,
      name: b.name,
      companyName: comp?.trade_name || comp?.legal_name || 'Empresa',
    };
  });
  const branchNameById = new Map(branches.map((b) => [b.id, `${b.name} (${b.companyName})`]));

  const activeEmployees = employeesRes.data ?? [];

  const acksByNotice = new Map<string, Map<string, string>>();
  for (const ack of acksRes.data ?? []) {
    let map = acksByNotice.get(ack.notice_id);
    if (!map) {
      map = new Map();
      acksByNotice.set(ack.notice_id, map);
    }
    map.set(ack.employee_id, ack.acknowledged_at);
  }

  const notices: PanelNoticeItemDTO[] = (noticesRes.data ?? []).map((n) => {
    const scopeLabel = n.branch_id
      ? `Filial: ${branchNameById.get(n.branch_id) ?? 'Filial'}`
      : n.company_id
        ? `Empresa: ${companyNameById.get(n.company_id) ?? 'Empresa'}`
        : 'Toda a Organização';

    const scopedEmployees = activeEmployees.filter(
      (e) =>
        (n.company_id === null || e.company_id === n.company_id) &&
        (n.branch_id === null || e.branch_id === n.branch_id),
    );

    const ackMap = acksByNotice.get(n.id) ?? new Map<string, string>();
    const acknowledgedEmployees: PanelNoticeItemDTO['acknowledgedEmployees'] = [];
    const pendingEmployees: PanelNoticeItemDTO['pendingEmployees'] = [];

    for (const emp of scopedEmployees) {
      const ackAt = ackMap.get(emp.id);
      if (ackAt) {
        acknowledgedEmployees.push({
          employeeId: emp.id,
          fullName: emp.full_name,
          acknowledgedAt: ackAt,
        });
      } else {
        pendingEmployees.push({
          employeeId: emp.id,
          fullName: emp.full_name,
        });
      }
    }

    return {
      id: n.id,
      title: n.title,
      body: n.body,
      priority: n.priority as NoticePriority,
      requiresAck: n.requires_ack,
      active: n.active,
      scopeLabel,
      publishedAt: n.published_at,
      expiresAt: n.expires_at,
      targetCount: scopedEmployees.length,
      acknowledgedCount: acknowledgedEmployees.length,
      acknowledgedEmployees,
      pendingEmployees,
    };
  });

  return { notices, companies, branches };
}

export async function getSelfNoticesForEmployee(
  organizationId: string,
  employeeId: string,
): Promise<SelfNoticeItemDTO[]> {
  const supabase = await createSupabaseServerClient();

  const [noticesRes, acksRes] = await Promise.all([
    supabase
      .from('notices')
      .select('id, title, body, priority, requires_ack, published_at, expires_at')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('published_at', { ascending: false })
      .limit(30),
    supabase
      .from('notice_acknowledgments')
      .select('notice_id, acknowledged_at')
      .eq('organization_id', organizationId)
      .eq('employee_id', employeeId),
  ]);

  const ackMap = new Map<string, string>();
  for (const a of acksRes.data ?? []) {
    ackMap.set(a.notice_id, a.acknowledged_at);
  }

  return (noticesRes.data ?? []).map((n) => {
    const ackAt = ackMap.get(n.id) ?? null;
    return {
      id: n.id,
      title: n.title,
      body: n.body,
      priority: n.priority as NoticePriority,
      requiresAck: n.requires_ack,
      publishedAt: n.published_at,
      expiresAt: n.expires_at,
      acknowledged: ackAt !== null,
      acknowledgedAt: ackAt,
    };
  });
}
