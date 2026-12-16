import 'server-only';
import { NextResponse } from 'next/server';
import { FiscalError } from '@/domain/fiscal/common';

type Delivery = { archive: Buffer; filename: string; fileSha256: string; auditId: string };
export async function fiscalDownload(build: () => Promise<Delivery | null>) {
  try {
    const result = await build();
    if (!result) return NextResponse.json({ message: 'Empresa indisponível.' }, { status: 404 });
    return new NextResponse(new Uint8Array(result.archive), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${result.filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-File-SHA256': result.fileSha256,
        'X-Fiscal-Audit-Id': result.auditId,
      },
    });
  } catch (error) {
    if (error instanceof FiscalError)
      return NextResponse.json({ message: error.message }, { status: 422 });
    return NextResponse.json(
      { message: 'Falha na leitura ou validação fiscal. Download bloqueado.' },
      { status: 503 },
    );
  }
}
