import { NextResponse } from 'next/server';
import { generatePunchReceiptPdf } from '@/domain/pdf/official-pdfs';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export const dynamic = 'force-dynamic';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ message: 'ID de batida inválido.' }, { status: 400 });
  }

  const session = await getSessionContext();
  if (!session || !session.activeOrg) {
    return NextResponse.json({ message: 'Sessão expirada.' }, { status: 401 });
  }

  const supabase = await createSupabaseServerClient();
  const { data: row, error } = await supabase
    .from('time_punches')
    .select(
      `
      id,
      nsr,
      punched_at,
      source,
      verification_method,
      geofence_status,
      distance_meters,
      integrity_hash,
      companies!inner ( legal_name, cnpj ),
      branches!inner ( name, timezone ),
      employees!inner ( full_name, cpf )
    `,
    )
    .eq('id', id)
    .eq('organization_id', session.activeOrg.organizationId)
    .maybeSingle();

  if (error || !row) {
    return NextResponse.json({ message: 'Comprovante não encontrado.' }, { status: 404 });
  }

  const company = Array.isArray(row.companies) ? row.companies[0]! : row.companies;
  const branch = Array.isArray(row.branches) ? row.branches[0]! : row.branches;
  const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;

  const pdfBytes = await generatePunchReceiptPdf({
    companyLegalName: company.legal_name,
    companyCnpj: company.cnpj.trim(),
    branchName: branch.name,
    branchTimezone: branch.timezone,
    employeeFullName: emp.full_name,
    employeeCpf: emp.cpf.trim(),
    nsr: Number(row.nsr),
    punchedAtUtc: row.punched_at,
    source: row.source,
    verificationMethod: row.verification_method,
    geofenceStatus: row.geofence_status,
    distanceMeters: row.distance_meters,
    integrityHash: row.integrity_hash.trim(),
  });

  const filename = `comprovante-ponto-nsr-${String(row.nsr).padStart(9, '0')}.pdf`;
  return new NextResponse(Buffer.from(pdfBytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
