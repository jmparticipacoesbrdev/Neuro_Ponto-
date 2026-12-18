import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { PayrollDataError, serializePayrollCsv } from '@/domain/payroll/payroll-export';
import { buildPayrollXlsxParts } from '@/domain/payroll/payroll-xlsx';
import { zipXlsxParts } from '@/infrastructure/payroll/xlsx-zip';
import { requestLogger } from '@/infrastructure/observability/request-context';
import {
  getPayrollReport,
  logPayrollExport,
} from '@/infrastructure/repositories/payroll-repository';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';

const querySchema = z.object({
  companyId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  branchId: z.string().uuid().nullable(),
  format: z.enum(['csv', 'xlsx']),
});

export async function GET(request: Request) {
  const session = await getSessionContext();
  if (!session) {
    return NextResponse.json({ message: 'Nao autenticado.' }, { status: 401 });
  }
  if (!session.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    companyId: url.searchParams.get('companyId'),
    month: url.searchParams.get('month'),
    branchId: url.searchParams.get('branchId') || null,
    format: url.searchParams.get('format') ?? 'csv',
  });
  if (!parsed.success) {
    return NextResponse.json(
      { message: 'Informe companyId, month (YYYY-MM), branchId opcional e format csv|xlsx.' },
      { status: 400 },
    );
  }
  const { companyId, month, branchId, format } = parsed.data;

  const log = await requestLogger('/api/payroll/export');
  let report;
  try {
    report = await getPayrollReport({
      organizationId: session.activeOrg.organizationId,
      companyId,
      referenceMonth: month,
      branchId,
    });
  } catch (error) {
    if (error instanceof PayrollDataError) {
      return NextResponse.json({ message: error.message }, { status: 422 });
    }
    log.error('payroll.export-failed', { err: error, companyId, month });
    return NextResponse.json({ message: 'Falha ao gerar a exportacao.' }, { status: 500 });
  }
  if (!report) {
    return NextResponse.json({ message: 'Empresa ou filial nao encontrada.' }, { status: 404 });
  }

  // A09-03: gera o arquivo inteiro em memória ANTES de registrar a auditoria. Falha de
  // geração não produz evento; o evento identifica os bytes entregues (hash e tamanho).
  const baseName = `folha_${report.company.cnpj}_${month}`;
  let file: { bytes: Uint8Array; contentType: string; filename: string };
  try {
    file =
      format === 'csv'
        ? {
            bytes: new TextEncoder().encode(
              serializePayrollCsv(report.lines, { companyCnpj: report.company.cnpj, referenceMonth: month }),
            ),
            contentType: 'text/csv; charset=utf-8',
            filename: `${baseName}.csv`,
          }
        : {
            bytes: zipXlsxParts(
              buildPayrollXlsxParts(report.lines, report.kpis, {
                companyLegalName: report.company.legalName,
                companyCnpj: report.company.cnpj,
                referenceMonth: month,
                branchName: report.branch?.name ?? null,
                generatedAtIso: new Date().toISOString(),
              }),
            ),
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            filename: `${baseName}.xlsx`,
          };
  } catch (error) {
    log.error('payroll.generation-failed', { err: error, companyId, month, format });
    return NextResponse.json({ message: 'Falha ao gerar o arquivo da folha.' }, { status: 500 });
  }
  const fileSha256 = createHash('sha256').update(file.bytes).digest('hex');

  try {
    await logPayrollExport({
      organizationId: session.activeOrg.organizationId,
      companyId,
      referenceMonth: month,
      branchId,
      format,
      rowCount: report.lines.length,
      fileSha256,
      byteSize: file.bytes.byteLength,
    });
  } catch (error) {
    log.error('payroll.audit-failed', { err: error, companyId, month });
    return NextResponse.json(
      { message: 'Falha ao registrar a auditoria da exportacao.' },
      { status: 500 },
    );
  }
  log.info('payroll.exported', {
    companyId, month, branchId, format, rows: report.lines.length, fileSha256, bytes: file.bytes.byteLength,
  });

  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Payroll-Closed-Timesheets': String(report.kpis.closedTimesheetsCount),
    'X-Payroll-Open-Timesheets': String(report.kpis.openTimesheetsCount),
    'X-Payroll-Sha256': fileSha256,
    'Content-Type': file.contentType,
    'Content-Disposition': `attachment; filename="${file.filename}"`,
  });
  return new Response(new Uint8Array(file.bytes), { status: 200, headers });
}
