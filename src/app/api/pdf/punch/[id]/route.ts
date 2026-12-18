import { NextResponse } from 'next/server';
import { generatePunchReceiptPdf } from '@/domain/pdf/official-pdfs';
import { loadPunchTimeZones } from '@/infrastructure/repositories/punch-time-zones';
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
      branches!inner ( name, timezone, companies!inner ( legal_name, cnpj ) ),
      employees!inner ( full_name, cpf )
    `,
    )
    .eq('id', id)
    .eq('organization_id', session.activeOrg.organizationId)
    .maybeSingle();

  if (error || !row) {
    return NextResponse.json({ message: 'Comprovante não encontrado.' }, { status: 404 });
  }

  // time_punches nao tem FK direta para companies: a empresa vem pela FK composta da filial.
  const branch = Array.isArray(row.branches) ? row.branches[0]! : row.branches;
  const company = Array.isArray(branch.companies) ? branch.companies[0]! : branch.companies;
  const emp = Array.isArray(row.employees) ? row.employees[0]! : row.employees;

  // A05-01: o comprovante mostra o fuso em que a batida foi capturada, não o fuso atual da filial.
  let captured;
  try {
    captured = (await loadPunchTimeZones(supabase, [row.id])).get(row.id);
  } catch {
    return NextResponse.json({ message: 'Falha ao carregar o comprovante.' }, { status: 503 });
  }

  const pdfBytes = await generatePunchReceiptPdf({
    companyLegalName: company.legal_name,
    companyCnpj: company.cnpj.trim(),
    branchName: branch.name,
    branchTimezone: captured?.zone ?? branch.timezone,
    timeZoneReconstructed: captured?.reconstructed ?? false,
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
