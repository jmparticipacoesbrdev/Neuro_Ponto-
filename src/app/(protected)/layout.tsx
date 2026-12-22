import { redirect } from 'next/navigation';
import { getPendingApprovalsCount } from '@/infrastructure/repositories/approvals-repository';
import {
  canAccessPanel,
  canManageDirectory,
  getSelfDisplayName,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { getSelfPendingActionsCount } from '@/infrastructure/repositories/self-pending-repository';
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
  const [pendingApprovalsCount, displayName, selfPendingCount] = await Promise.all([
    openPanel && session.activeOrg
      ? getPendingApprovalsCount(session.activeOrg.organizationId)
      : Promise.resolve(0),
    session.activeOrg
      ? getSelfDisplayName(session.activeOrg.organizationId, session.userId)
      : Promise.resolve(null),
    // Quem tem painel vê no sino as aprovações; o colaborador vê o que espera uma ação dele.
    !openPanel && session.activeOrg
      ? getSelfPendingActionsCount(session.activeOrg.organizationId, session.userId)
      : Promise.resolve(0),
  ]);

  return (
    <NavClient
      email={session.email}
      displayName={displayName}
      memberships={session.memberships}
      activeOrgId={session.activeOrg?.organizationId ?? null}
      canOpenPanel={openPanel}
      canOpenDirectory={canManageDirectory(session.activeOrg?.role)}
      pendingApprovalsCount={pendingApprovalsCount}
      selfPendingCount={selfPendingCount}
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
