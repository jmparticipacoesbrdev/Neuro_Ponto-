import { redirect } from 'next/navigation';
import { getPendingApprovalsCount } from '@/infrastructure/repositories/approvals-repository';
import {
  canAccessPanel,
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { NavClient } from './nav-client';
import { OrgChooserClient } from './org-chooser-client';

export default async function ProtectedLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await getSessionContext();
  if (!session) {
    redirect('/login');
  }

  const openPanel = canAccessPanel(session.activeOrg?.role);
  const pendingApprovalsCount =
    openPanel && session.activeOrg
      ? await getPendingApprovalsCount(session.activeOrg.organizationId)
      : 0;

  return (
    <NavClient
      email={session.email}
      memberships={session.memberships}
      activeOrgId={session.activeOrg?.organizationId ?? null}
      canOpenPanel={openPanel}
      canOpenDirectory={canManageDirectory(session.activeOrg?.role)}
      pendingApprovalsCount={pendingApprovalsCount}
    >
      {/* A02-04: com vários vínculos e sem preferência válida, nada é exibido antes da escolha. */}
      {session.orgSelection ? (
        <OrgChooserClient reason={session.orgSelection} memberships={session.memberships} />
      ) : (
        children
      )}
    </NavClient>
  );
}
