import 'server-only';
import { generateAej, type AejAbsenceItem, type AejMarkingItem } from '@/domain/fiscal/aej';
import { generateAfdRepP } from '@/domain/fiscal/afd';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { getMonthPeriodBounds } from './timesheets-repository';

export async function exportCompanyAfd(params: {
  organizationId: string;
  companyId: string;
  periodStart: string;
  periodEnd: string;
  userId: string;
}) {
  const supabase = await createSupabaseServerClient();

  const { data: company } = await supabase
    .from('companies')
    .select('id, legal_name, cnpj')
    .eq('id', params.companyId)
    .eq('organization_id', params.organizationId)
    .maybeSingle();

  if (!company) return null;

  const { data: punches } = await supabase
    .from('time_punches')
    .select('nsr, punched_at, source, integrity_hash, employees!inner(cpf), branches!inner(timezone)')
    .eq('organization_id', params.organizationId)
    .eq('company_id', company.id)
    .gte('punched_at', `${params.periodStart}T00:00:00Z`)
    .lte('punched_at', `${params.periodEnd}T23:59:59Z`)
    .order('nsr', { ascending: true });

  const firstBranch = punches?.[0]
    ? Array.isArray(punches[0].branches)
      ? punches[0].branches[0]
      : punches[0].branches
    : null;

  const afd = generateAfdRepP({
    companyCnpj: company.cnpj.trim(),
    companyLegalName: company.legal_name,
    repPIdentifier: company.cnpj.trim().padStart(17, '9'),
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
    generatedAtUtc: new Date().toISOString(),
    timeZone: firstBranch?.timezone ?? 'America/Sao_Paulo',
    punches: (punches ?? []).map((p) => {
      const emp = Array.isArray(p.employees) ? p.employees[0]! : p.employees;
      return {
        nsr: p.nsr,
        punchedAtUtc: p.punched_at,
        employeeCpf: emp.cpf.trim(),
        source: p.source as 'WEB' | 'MOBILE' | 'TOTEM',
        integrityHash: p.integrity_hash.trim(),
      };
    }),
  });

  await supabase.from('fiscal_export_logs').insert({
    organization_id: params.organizationId,
    company_id: company.id,
    export_type: 'AFD',
    period_start: params.periodStart,
    period_end: params.periodEnd,
    record_count: afd.recordCount,
    file_sha256: afd.fileSha256,
    exported_by_user_id: params.userId,
  });

  return {
    filename: `AFD_${company.cnpj.trim()}_${params.periodStart}_${params.periodEnd}.txt`,
    ...afd,
  };
}

export async function exportCompanyAej(params: {
  organizationId: string;
  companyId: string;
  referenceMonth: string;
  userId: string;
}) {
  const supabase = await createSupabaseServerClient();
  const { periodStart, periodEnd } = getMonthPeriodBounds(params.referenceMonth);

  const { data: company } = await supabase
    .from('companies')
    .select('id, legal_name, cnpj')
    .eq('id', params.companyId)
    .eq('organization_id', params.organizationId)
    .maybeSingle();

  if (!company) return null;

  const [empRes, schRes, punchRes, adjRes, vacRes, bankRes] = await Promise.all([
    supabase
      .from('employees')
      .select('id, cpf, full_name, work_schedule_id, branches!inner(timezone)')
      .eq('organization_id', params.organizationId)
      .eq('company_id', company.id)
      .order('full_name', { ascending: true }),
    supabase
      .from('work_schedules')
      .select('*')
      .eq('organization_id', params.organizationId),
    supabase
      .from('time_punches')
      .select('id, employee_id, punched_at')
      .eq('company_id', company.id)
      .gte('punched_at', `${periodStart}T00:00:00Z`)
      .lte('punched_at', `${periodEnd}T23:59:59Z`)
      .order('punched_at', { ascending: true }),
    supabase
      .from('punch_adjustments')
      .select('*')
      .eq('company_id', company.id)
      .eq('status', 'APPROVED')
      .gte('shift_date', periodStart)
      .lte('shift_date', periodEnd),
    supabase
      .from('vacation_requests')
      .select('employee_id, start_date, end_date')
      .eq('company_id', company.id)
      .eq('status', 'APPROVED')
      .lte('start_date', periodEnd)
      .gte('end_date', periodStart),
    supabase
      .from('time_bank_entries')
      .select('employee_id, minutes')
      .eq('company_id', company.id),
  ]);

  const balanceByEmp = new Map<string, number>();
  for (const b of bankRes.data ?? []) {
    balanceByEmp.set(b.employee_id, (balanceByEmp.get(b.employee_id) ?? 0) + b.minutes);
  }

  const disregardedReasons = new Map<string, string>();
  const markings: AejMarkingItem[] = [];
  const absences: AejAbsenceItem[] = [];

  for (const adj of adjRes.data ?? []) {
    if (adj.adjustment_type === 'DISREGARD_PUNCH' && adj.target_punch_id) {
      disregardedReasons.set(adj.target_punch_id, adj.reason);
    } else if (adj.adjustment_type === 'INCLUDE_PUNCH' && adj.requested_punched_at) {
      markings.push({
        employeeId: adj.employee_id,
        timestampUtc: adj.requested_punched_at,
        origin: 'I',
        reason: adj.reason,
      });
    } else if (adj.adjustment_type === 'EXCUSED_ABSENCE') {
      absences.push({
        employeeId: adj.employee_id,
        date: adj.shift_date,
        type: 'EXCUSED',
        minutes: adj.excused_minutes ?? 480,
      });
    }
  }

  for (const p of punchRes.data ?? []) {
    const disReason = disregardedReasons.get(p.id) ?? null;
    markings.push({
      employeeId: p.employee_id,
      timestampUtc: p.punched_at,
      origin: disReason ? 'D' : 'O',
      reason: disReason,
    });
  }

  for (const v of vacRes.data ?? []) {
    const s = new Date(`${v.start_date}T00:00:00Z`);
    const e = new Date(`${v.end_date}T00:00:00Z`);
    for (let d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      if (iso >= periodStart && iso <= periodEnd) {
        absences.push({
          employeeId: v.employee_id,
          date: iso,
          type: 'VACATION',
          minutes: 480,
        });
      }
    }
  }

  const scheduleCodeMap = new Map<string, string>();
  const schedules = (schRes.data ?? []).map((s, idx) => {
    const code = `SCH${idx + 1}`;
    scheduleCodeMap.set(s.id, code);
    return {
      code,
      entryTime: s.entry_time ? s.entry_time.slice(0, 5) : null,
      exitTime: s.exit_time ? s.exit_time.slice(0, 5) : null,
      dailyExpectedMinutes: s.daily_expected_minutes,
      breakMinutes: s.break_minutes,
    };
  });

  const employees = (empRes.data ?? []).map((e) => ({
    id: e.id,
    cpf: e.cpf.trim(),
    fullName: e.full_name,
    scheduleCode: scheduleCodeMap.get(e.work_schedule_id) ?? 'SCH1',
    bankBalanceMinutes: balanceByEmp.get(e.id) ?? 0,
  }));

  const firstBranch = empRes.data?.[0]
    ? Array.isArray(empRes.data[0].branches)
      ? empRes.data[0].branches[0]
      : empRes.data[0].branches
    : null;

  const aej = generateAej({
    companyCnpj: company.cnpj.trim(),
    companyLegalName: company.legal_name,
    repPIdentifier: company.cnpj.trim().padStart(17, '9'),
    periodStart,
    periodEnd,
    generatedAtUtc: new Date().toISOString(),
    timeZone: firstBranch?.timezone ?? 'America/Sao_Paulo',
    schedules,
    employees,
    markings,
    absences,
  });

  await supabase.from('fiscal_export_logs').insert({
    organization_id: params.organizationId,
    company_id: company.id,
    export_type: 'AEJ',
    period_start: periodStart,
    period_end: periodEnd,
    record_count: aej.recordCount,
    file_sha256: aej.fileSha256,
    exported_by_user_id: params.userId,
  });

  return {
    filename: `AEJ_${company.cnpj.trim()}_${params.referenceMonth}.txt`,
    ...aej,
  };
}

export async function getFiscalDashboard(organizationId: string) {
  const supabase = await createSupabaseServerClient();
  const [companiesRes, logsRes] = await Promise.all([
    supabase
      .from('companies')
      .select('id, legal_name, trade_name, cnpj')
      .eq('organization_id', organizationId)
      .eq('active', true)
      .order('trade_name', { ascending: true }),
    supabase
      .from('fiscal_export_logs')
      .select('*, companies!inner(trade_name, cnpj)')
      .eq('organization_id', organizationId)
      .order('exported_at', { ascending: false })
      .limit(30),
  ]);

  return {
    companies: (companiesRes.data ?? []).map((c) => ({
      id: c.id,
      legalName: c.legal_name,
      tradeName: c.trade_name,
      cnpj: c.cnpj.trim(),
    })),
    logs: (logsRes.data ?? []).map((l) => {
      const comp = Array.isArray(l.companies) ? l.companies[0]! : l.companies;
      return {
        id: l.id,
        exportType: l.export_type as 'AFD' | 'AEJ',
        companyName: comp.trade_name,
        companyCnpj: comp.cnpj.trim(),
        periodStart: l.period_start,
        periodEnd: l.period_end,
        recordCount: l.record_count,
        fileSha256: l.file_sha256.trim(),
        exportedAt: l.exported_at,
      };
    }),
  };
}
