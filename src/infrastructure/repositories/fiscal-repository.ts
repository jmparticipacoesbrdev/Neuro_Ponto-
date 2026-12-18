import 'server-only';
import { validateLayout } from '@/domain/fiscal/validate';
import { generateAej, type Employment, type AejMark } from '@/domain/fiscal/aej';
import { generateAfdRepP, type RepRecord } from '@/domain/fiscal/afd';
import { check, dh, FiscalError, validDate } from '@/domain/fiscal/common';
import { canonicalJson, computeTimesheetHash } from '@/domain/timesheet/timesheet-hash';
import type { DailyCalculationResult, WorkSchedule } from '@/domain/clt/types';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import {
  auditProof,
  checkRegistrationDocument,
  fiscalConfig,
  signedArchive,
  type Kind,
} from '@/infrastructure/fiscal/sign';
import { getMonthPeriodBounds } from './timesheets-repository';
import { readAll } from './complete-read';

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Scope = { organizationId: string; companyId: string; userId: string };
type Period = Scope & { periodStart: string; periodEnd: string };
type Snapshot = {
  employeeCpf: string;
  employeeFullName: string;
  branchTimezone: string;
  schedule: WorkSchedule;
  days: DailyCalculationResult[];
  bankEntries: { entry_type: string; minutes: number; expires_at: string | null; note: string }[];
};

function plusDay(day: string, n: number) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

async function fiscalRecords(db: Client, p: Period) {
  return readAll((from, to) =>
    db
      .from('rep_fiscal_records')
      .select('*', { count: 'exact' })
      .eq('organization_id', p.organizationId)
      .eq('company_id', p.companyId)
      .gte('local_day', p.periodStart)
      .lte('local_day', p.periodEnd)
      .order('nsr')
      .range(from, to),
  );
}

async function employments(db: Client, p: Period): Promise<Employment[]> {
  const { organizationId, companyId, periodStart, periodEnd } = p;
  const month = periodStart.slice(0, 7);
  const before = plusDay(periodStart, -1);
  const [people, sheets, records, adjustments, ledger] = await Promise.all([
    readAll((from, to) =>
      db
        .from('employees')
        .select('id,cpf,admission_date,terminated_at,esocial_registration', { count: 'exact' })
        .eq('organization_id', organizationId)
        .eq('company_id', companyId)
        .lte('admission_date', periodEnd)
        .or('terminated_at.is.null,terminated_at.gte.' + periodStart)
        .order('id')
        .range(from, to),
    ),
    readAll((from, to) =>
      db
        .from('monthly_timesheets')
        .select('id,employee_id,snapshot_json,totals_json,timesheet_hash,reference_month', {
          count: 'exact',
        })
        .eq('organization_id', organizationId)
        .eq('company_id', companyId)
        .in('reference_month', [month, before.slice(0, 7)])
        .order('id')
        .range(from, to),
    ),
    fiscalRecords(db, { ...p, periodEnd: plusDay(periodEnd, 1) }),
    readAll((from, to) =>
      db
        .from('punch_adjustments')
        .select(
          'id,employee_id,adjustment_type,target_punch_id,requested_punched_at,reason,shift_date,time_zone',
          { count: 'exact' },
        )
        .eq('organization_id', organizationId)
        .eq('company_id', companyId)
        .eq('status', 'APPROVED')
        .gte('shift_date', periodStart)
        .lte('shift_date', periodEnd)
        .order('id')
        .range(from, to),
    ),
    readAll((from, to) =>
      db
        .from('time_bank_entries')
        .select('id,employee_id,timesheet_id,entry_type,minutes,expires_at,note', {
          count: 'exact',
        })
        .eq('organization_id', organizationId)
        .eq('company_id', companyId)
        .eq('reference_month', month)
        .order('id')
        .range(from, to),
    ),
  ]);
  const byEmployee = new Map(
    sheets.filter((s) => s.reference_month === month).map((s) => [s.employee_id, s]),
  );
  const punches = new Map(records.filter((r) => r.punch_id).map((r) => [r.punch_id!, r]));
  const includes = new Map(
    adjustments.filter((a) => a.adjustment_type === 'INCLUDE_PUNCH').map((a) => ['adj:' + a.id, a]),
  );
  const ignored = new Map(
    adjustments
      .filter((a) => a.adjustment_type === 'DISREGARD_PUNCH')
      .map((a) => [a.target_punch_id, a]),
  );
  const consumed = new Set<string>();
  // Exits from an overnight shift belong to the prior shift's AEJ.
  for (const sheet of sheets.filter((s) => s.reference_month !== month)) {
    const snapshot = sheet.snapshot_json as unknown as Snapshot;
    for (const pair of snapshot.days.at(-1)?.pairs ?? []) {
      for (const id of [pair.entryPunchId, pair.exitPunchId]) {
        if (punches.get(id)?.employee_id === sheet.employee_id) consumed.add(id);
      }
    }
  }
  const result = people.map((person) => {
    const sheet = byEmployee.get(person.id);
    check(sheet, 'Feche os espelhos de todos os vínculos da competência antes de emitir o AEJ.');
    const snapshot = sheet.snapshot_json as unknown as Snapshot;
    check(
      computeTimesheetHash({
        organizationId,
        companyId,
        employeeId: person.id,
        referenceMonth: month,
        snapshot,
        totals: sheet.totals_json,
      }) === sheet.timesheet_hash,
      'Hash do espelho divergente.',
    );
    check(
      snapshot.schedule && snapshot.bankEntries && snapshot.employeeCpf === person.cpf,
      'Espelho sem dados contratuais congelados ou com CPF divergente. Revise o histórico.',
    );
    const emp: Employment = {
      cpf: snapshot.employeeCpf,
      name: snapshot.employeeFullName,
      schedule: snapshot.schedule,
      registration: person.esocial_registration,
      marks: [],
      events: [],
    };
    function mark(id: string, type: AejMark['type'], pair: number) {
      check(!consumed.has(id), 'Marcação duplicada no espelho.');
      consumed.add(id);
      const inclusion = includes.get(id);
      if (inclusion) {
        check(
          type !== 'D' && inclusion.employee_id === person.id && inclusion.requested_punched_at,
          'Inclusão sem vínculo válido.',
        );
        emp.marks.push({
          type,
          pair,
          source: 'I',
          // A08-02: fuso congelado na aprovação; inclusões antigas seguem o do espelho.
          stamp: dh(inclusion.requested_punched_at, inclusion.time_zone ?? snapshot.branchTimezone),
          reason: inclusion.reason,
        });
      } else {
        const record = punches.get(id);
        const removal = ignored.get(id);
        check(
          record &&
            record.employee_id === person.id &&
            (type === 'D') === Boolean(removal) &&
            (!removal || removal.employee_id === person.id),
          'Marcação sem correspondência no REP-P.',
        );
        emp.marks.push({
          type,
          pair,
          source: 'O',
          stamp: dh(record.occurred_at, record.zone),
          reason: removal?.reason,
        });
      }
    }
    for (const day of snapshot.days) {
      if (
        day.shiftDate < person.admission_date ||
        (person.terminated_at && day.shiftDate > person.terminated_at)
      )
        continue;
      check(
        !day.unpairedPunchIds.length,
        'Resolva as marcações incompletas antes de emitir o AEJ.',
      );
      const startIndex = emp.marks.length;
      day.pairs.forEach((pair, i) => {
        mark(pair.entryPunchId, 'E', i + 1);
        mark(pair.exitPunchId, 'S', i + 1);
      });
      for (const id of day.disregardedPunchIds) mark(id, 'D', 0);
      const ordered = emp.marks
        .splice(startIndex)
        .sort((a, b) => Date.parse(a.stamp) - Date.parse(b.stamp));
      emp.marks.push(...ordered);
      if (day.status === 'ABSENT') emp.events.push({ type: '2', date: day.shiftDate });
      if (
        day.status === 'DAY_OFF' &&
        snapshot.schedule.config.dsrWeekday === new Date(day.shiftDate).getUTCDay()
      )
        emp.events.push({ type: '1', date: day.shiftDate });
    }
    const movements = ledger.filter((l) => l.employee_id === person.id);
    const actual = movements.map(({ entry_type, minutes, expires_at, note }) =>
      canonicalJson({ entry_type, minutes, expires_at, note }),
    );
    check(
      movements.every((l) => l.timesheet_id === sheet.id) &&
        canonicalJson(actual.sort()) ===
          canonicalJson(snapshot.bankEntries.map(canonicalJson).sort()),
      'Banco de horas divergente do espelho.',
    );
    for (const movement of movements)
      emp.events.push({ type: '3', date: periodEnd, minutes: movement.minutes });
    return emp;
  });
  check(
    [...punches].every(([id, r]) => r.local_day > periodEnd || consumed.has(id)) &&
      [...includes.keys()].every((id) => consumed.has(id)) &&
      [...ignored.keys()].every((id) => id && consumed.has(id)) &&
      ledger.every((l) => byEmployee.has(l.employee_id)) &&
      result.length === byEmployee.size,
    'Existem marcações, vínculos ou movimentos sem correspondência no fechamento.',
  );
  return result;
}

export function fiscalSetupMessage(type: Kind) {
  try {
    if (!process.env.REP_INPI)
      return 'Falta o registro do software no INPI. A emissão também exige a identificação e o certificado ICP-Brasil do desenvolvedor.';
    fiscalConfig(type);
    return null;
  } catch (error) {
    return error instanceof FiscalError ? error.message : 'Configuração fiscal inválida.';
  }
}

async function exportSigned(p: Period, type: Kind) {
  check(
    validDate(p.periodStart) && validDate(p.periodEnd) && p.periodStart <= p.periodEnd,
    'Período fiscal inválido.',
  );
  const config = fiscalConfig(type);
  const db = await createSupabaseServerClient();
  const { data: revision, error: revisionError } = await db.rpc('fiscal_revision', {
    p_company_id: p.companyId,
  });
  check(!revisionError, 'Falha ao obter a versão fiscal.');
  if (!revision) return null;
  const { data: company, error } = await db
    .from('companies')
    .select('id,legal_name,cnpj')
    .eq('organization_id', p.organizationId)
    .eq('id', p.companyId)
    .maybeSingle();
  check(!error, 'Falha ao carregar o empregador.');
  if (!company) return null;
  const { data: registration, error: regError } = await db
    .from('rep_registrations')
    .select('inpi,inpi_document_sha256,developer_id,ptrp_developer_id,cno,verified_from')
    .eq('organization_id', p.organizationId)
    .eq('company_id', p.companyId)
    .maybeSingle();
  check(
    !regError &&
      registration &&
      registration.inpi === config.inpi &&
      (type === 'AFD' ? registration.developer_id : registration.ptrp_developer_id) ===
        config.developer,
    'Cadastro fiscal ausente ou divergente. Confira o certificado de registro do INPI e os responsáveis.',
  );
  await checkRegistrationDocument(config.inpiDocument, registration.inpi_document_sha256);
  check(
    p.periodStart >= registration.verified_from,
    'Período anterior ao histórico fiscal conferido.',
  );
  const employer = {
    cno: registration.cno ?? undefined,
    companyCnpj: company.cnpj.trim(),
    companyLegalName: company.legal_name,
    inpi: config.inpi,
    developer: config.developer,
    start: p.periodStart,
    end: p.periodEnd,
    generated: dh(new Date().toISOString(), config.zone),
  };
  const file =
    type === 'AFD'
      ? generateAfdRepP(employer, (await fiscalRecords(db, p)) as RepRecord[])
      : generateAej(
          { ...employer, developerName: config.developerName, email: config.email },
          await employments(db, p),
        );
  validateLayout(type, file.bytes);
  const signed = await signedArchive(file, config);
  const manifest = JSON.stringify({
    organizationId: p.organizationId,
    companyId: p.companyId,
    companyCnpj: employer.companyCnpj,
    type,
    version: type === 'AFD' ? '004' : '002',
    revision,
    inpi: config.inpi,
    developer: config.developer,
    start: p.periodStart,
    end: p.periodEnd,
    filename: file.filename,
    count: file.recordCount,
    fileHash: file.fileSha256,
    signatureHash: signed.signatureHash,
    certificateHash: config.certificateHash,
  });
  const audit = await db.rpc('audit_fiscal_export', {
    p_manifest: manifest,
    p_proof: auditProof(p.userId, manifest),
  });
  if (audit.error || !audit.data)
    throw new FiscalError(
      audit.error?.message.includes('STALE_FISCAL_DATA')
        ? 'Dados alterados durante a emissão. Gere o arquivo novamente.'
        : 'Auditoria indisponível. A entrega do arquivo foi bloqueada.',
    );
  return {
    archive: signed.archive,
    filename: file.filename.replace(/\.txt$/, '.zip'),
    fileSha256: file.fileSha256,
    auditId: audit.data,
  };
}

export const exportCompanyAfd = (p: Period) => exportSigned(p, 'AFD');
export const exportCompanyAej = (p: Scope & { referenceMonth: string }) =>
  exportSigned({ ...p, ...getMonthPeriodBounds(p.referenceMonth) }, 'AEJ');

export async function getFiscalDashboard(organizationId: string) {
  const supabase = await createSupabaseServerClient();
  const [companiesRes, logsRes] = await Promise.all([
    readAll((from, to) =>
      supabase
        .from('companies')
        .select('id, legal_name, trade_name, cnpj', { count: 'exact' })
        .eq('organization_id', organizationId)
        .eq('active', true)
        .order('trade_name', { ascending: true })
        .order('id')
        .range(from, to),
    ),
    supabase
      .from('fiscal_export_logs')
      .select('*, companies!inner(trade_name, cnpj)')
      .eq('organization_id', organizationId)
      .order('exported_at', { ascending: false })
      .limit(30),
  ]);

  if (logsRes.error) throw new FiscalError('Histórico fiscal indisponível.');
  return {
    companies: companiesRes.map((c) => ({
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
        companyCnpj: l.company_cnpj ?? comp.cnpj.trim(),
        periodStart: l.period_start,
        periodEnd: l.period_end,
        recordCount: l.record_count,
        fileSha256: l.file_sha256.trim(),
        exportedAt: l.exported_at,
      };
    }),
  };
}
