import { fiscalDownload } from '@/infrastructure/fiscal/download';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { exportCompanyAfd } from '@/infrastructure/repositories/fiscal-repository';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';

const querySchema = z.object({
  companyId: z.string().uuid(),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export async function GET(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    companyId: url.searchParams.get('companyId'),
    start: url.searchParams.get('start'),
    end: url.searchParams.get('end'),
  });

  if (!parsed.success) {
    return NextResponse.json(
      { message: 'Informe companyId, start (YYYY-MM-DD) e end (YYYY-MM-DD).' },
      { status: 400 },
    );
  }

  return fiscalDownload(() =>
    exportCompanyAfd({
      organizationId: session.activeOrg!.organizationId,
      companyId: parsed.data.companyId,
      periodStart: parsed.data.start,
      periodEnd: parsed.data.end,
      userId: session.userId,
    }),
  );
}
