import { redirect } from 'next/navigation';
import {
  canAccessPanel,
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { NavClient } from './nav-client';

export default async function ProtectedLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await getSessionContext();
  if (!session) {
    redirect('/login');
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <NavClient
        email={session.email}
        memberships={session.memberships}
        activeOrgId={session.activeOrg?.organizationId ?? null}
        canOpenPanel={canAccessPanel(session.activeOrg?.role)}
        canOpenDirectory={canManageDirectory(session.activeOrg?.role)}
      />
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
