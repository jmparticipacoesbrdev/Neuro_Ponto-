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
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
          Administracao Multi-Tenant
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          Cadastros — {activeOrg.organizationName}
        </h1>
      </div>

      <CadastrosClient directory={directory} currentIp={currentIp} />
    </div>
  );
}
