import { fiscalDownload } from '@/infrastructure/fiscal/download';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { exportCompanyAej } from '@/infrastructure/repositories/fiscal-repository';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';

const querySchema = z.object({
  companyId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

export async function GET(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    companyId: url.searchParams.get('companyId'),
    month: url.searchParams.get('month'),
  });

  if (!parsed.success) {
    return NextResponse.json({ message: 'Informe companyId e month (YYYY-MM).' }, { status: 400 });
  }

  return fiscalDownload(() =>
    exportCompanyAej({
      organizationId: session.activeOrg!.organizationId,
      companyId: parsed.data.companyId,
      referenceMonth: parsed.data.month,
      userId: session.userId,
    }),
  );
}
