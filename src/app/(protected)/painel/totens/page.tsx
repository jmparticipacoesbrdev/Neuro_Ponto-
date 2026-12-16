import { getSessionContext } from '@/infrastructure/repositories/session-context';
import {
  getTotensPanelData,
  listKioskLockoutsForOrg,
} from '@/infrastructure/repositories/totem-repository';
import { TotensClient } from './totens-client';

export default async function TotensPage() {
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        Nenhuma organização ativa vinculada a este usuário.
      </div>
    );
  }

  const [data, lockouts] = await Promise.all([
    getTotensPanelData(activeOrg.organizationId),
    listKioskLockoutsForOrg(activeOrg.organizationId),
  ]);

  return (
    <TotensClient
      initialDevices={data.devices}
      branches={data.branches}
      employeesLgpd={data.employeesLgpd}
      lockouts={lockouts}
    />
  );
}
