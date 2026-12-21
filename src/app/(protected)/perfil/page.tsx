import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { getSelfLastSignIn, getSelfProfile } from '@/infrastructure/repositories/self-profile-repository';
import { getSelfTotemLgpdContext } from '@/infrastructure/repositories/totem-repository';
import { PerfilClient } from './perfil-client';

export default async function PerfilPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const [profile, lastSignIn] = await Promise.all([
    getSelfProfile(activeOrg.organizationId, session.userId),
    getSelfLastSignIn(),
  ]);
  const lgpd = profile ? await getSelfTotemLgpdContext(activeOrg.organizationId, profile.employeeId) : null;

  return (
    <PerfilClient
      email={session.email}
      role={activeOrg.role}
      organizationName={activeOrg.organizationName}
      lastSignIn={lastSignIn}
      profile={profile}
      lgpd={lgpd}
    />
  );
}
