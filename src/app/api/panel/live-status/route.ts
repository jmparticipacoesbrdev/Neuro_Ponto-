import { NextResponse } from 'next/server';
import { getPanelLiveStatus } from '@/infrastructure/repositories/live-status-repository';
import { canAccessPanel, getSessionContext } from '@/infrastructure/repositories/session-context';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getSessionContext();
  if (!session || !session.activeOrg) {
    return NextResponse.json(
      { code: 'UNAUTHORIZED', message: 'Sessão expirada.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!canAccessPanel(session.activeOrg.role)) {
    return NextResponse.json(
      { code: 'FORBIDDEN', message: 'Acesso restrito a gestores e RH.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const data = await getPanelLiveStatus(session.activeOrg.organizationId);
  return NextResponse.json(data, {
    status: 200,
    headers: { 'Cache-Control': 'no-store, max-age=0' },
  });
}
