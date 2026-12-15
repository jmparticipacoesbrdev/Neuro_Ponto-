import { redirect } from 'next/navigation';
import {
  canAccessPanel,
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';

export default async function FechamentoLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await getSessionContext();
  if (!session) {
    redirect('/login');
  }

  if (!canManageDirectory(session.activeOrg?.role)) {
    redirect(canAccessPanel(session.activeOrg?.role) ? '/painel' : '/ponto');
  }

  return <>{children}</>;
}
