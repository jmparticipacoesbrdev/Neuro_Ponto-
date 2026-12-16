import { NextResponse } from 'next/server';
import {
  generateMonthlyTimesheetPdf,
  type TimesheetDayPdfRow,
} from '@/domain/pdf/official-pdfs';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export const dynamic = 'force-dynamic';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatRelativeMinute(minute: number): string {
  const norm = ((Math.round(minute) % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ message: 'ID de espelho inválido.' }, { status: 400 });
  }

  const session = await getSessionContext();
  if (!session || !session.activeOrg) {
    return NextResponse.json({ message: 'Sessão expirada.' }, { status: 401 });
  }

  const supabase = await createSupabaseServerClient();
  const { data: ts, error } = await supabase
    .from('monthly_timesheets')
    .select(
      'id, reference_month, status, closed_at, signed_at, signature_hash, timesheet_hash, snapshot_json, totals_json',
    )
    .eq('id', id)
    .eq('organization_id', session.activeOrg.organizationId)
    .maybeSingle();

  if (error || !ts) {
    return NextResponse.json({ message: 'Espelho de ponto não encontrado.' }, { status: 404 });
  }

  const snap = (ts.snapshot_json ?? {}) as {
    companyLegalName?: string;
    companyCnpj?: string;
    branchName?: string;
    branchTimezone?: string;
    employeeFullName?: string;
    employeeCpf?: string;
    scheduleName?: string;
    days?: Array<{
      shiftDate: string;
      status: string;
      pairs?: Array<{ entryMinute: number; exitMinute: number }>;
      expectedMinutes?: number;
      workedClockMinutes?: number;
      nightClockMinutes?: number;
      overtimeMinutes?: number;
      deficitMinutes?: number;
      flags?: string[];
    }>;
  };

  const tot = (ts.totals_json ?? {}) as Record<string, number | string | undefined>;
  const num = (k: string) => (typeof tot[k] === 'number' ? (tot[k] as number) : 0);

  const days: TimesheetDayPdfRow[] = (snap.days ?? []).map((d) => {
    const marks =
      d.pairs && d.pairs.length > 0
        ? d.pairs
            .map((p) => `${formatRelativeMinute(p.entryMinute)}-${formatRelativeMinute(p.exitMinute)}`)
            .join(' ')
        : '-';
    return {
      date: d.shiftDate,
      status: d.status,
      marks,
      expectedMinutes: d.expectedMinutes ?? 0,
      workedMinutes: d.workedClockMinutes ?? 0,
      nightMinutes: d.nightClockMinutes ?? 0,
      overtimeMinutes: d.overtimeMinutes ?? 0,
      deficitMinutes: d.deficitMinutes ?? 0,
      flags: d.flags ?? [],
    };
  });

  const pdfBytes = await generateMonthlyTimesheetPdf({
    companyLegalName: snap.companyLegalName ?? 'Empresa',
    companyCnpj: snap.companyCnpj ?? '',
    branchName: snap.branchName ?? 'Filial',
    branchTimezone: snap.branchTimezone ?? 'America/Sao_Paulo',
    employeeFullName: snap.employeeFullName ?? 'Colaborador',
    employeeCpf: snap.employeeCpf ?? '',
    scheduleName: snap.scheduleName ?? 'Escala',
    referenceMonth: ts.reference_month,
    status: ts.status,
    closedAtUtc: ts.closed_at,
    signedAtUtc: ts.signed_at,
    signedCpf: ts.signed_at ? (snap.employeeCpf ?? null) : null,
    integrityHash: ts.timesheet_hash.trim(),
    totals: {
      expectedMinutes: num('expectedMinutes'),
      workedMinutes: num('workedClockMinutes'),
      nightClockMinutes: num('nightClockMinutes'),
      nightReductionMinutes: num('nightReductionMinutes'),
      overtime50Minutes: num('overtime50Minutes'),
      overtime100Minutes: num('overtime100Minutes'),
      deficitMinutes: num('deficitMinutes'),
      bankCreditMinutes: Math.max(0, num('closingBankBalanceMinutes') - num('openingBankBalanceMinutes')),
      bankDebitMinutes: Math.max(0, num('openingBankBalanceMinutes') - num('closingBankBalanceMinutes')),
      bankBalanceMinutes: num('closingBankBalanceMinutes'),
      onCallStandbyMinutes: num('standbyMinutes'),
    },
    days,
  });

  const filename = `espelho-ponto-${ts.reference_month}-${ts.id.slice(0, 8)}.pdf`;
  return new NextResponse(Buffer.from(pdfBytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
