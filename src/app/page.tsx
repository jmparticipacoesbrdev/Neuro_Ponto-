import { redirect } from 'next/navigation';
import {
  canAccessPanel,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';

export default async function HomePage() {
  const session = await getSessionContext();
  if (!session) {
    redirect('/login');
  }

  if (canAccessPanel(session.activeOrg?.role)) {
    redirect('/painel');
  }

  redirect('/inicio');
}
