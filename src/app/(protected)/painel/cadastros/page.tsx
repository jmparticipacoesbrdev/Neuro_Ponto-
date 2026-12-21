import { PageHeader } from '@/components/ui';
import { headers } from 'next/headers';
import { getAdminDirectory } from '@/infrastructure/repositories/admin-repository';
import { clientIp } from '@/infrastructure/security/client-ip';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { CadastrosClient } from './cadastros-client';

export default async function CadastrosPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) {
    return null;
  }

  const directory = await getAdminDirectory(activeOrg.organizationId);
  // IP público de quem configura: atalho para cadastrar a rede do escritório.
  const currentIp = clientIp(await headers());

  return (
    <div className="space-y-6">
      <PageHeader
        title={<>Cadastros — {activeOrg.organizationName}</>}
      />

      <CadastrosClient directory={directory} currentIp={currentIp} />
    </div>
  );
}
