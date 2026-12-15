import { listOrgAdjustments } from '@/infrastructure/repositories/adjustments-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { AjustesClient } from './ajustes-client';

interface AjustesPageProps {
  searchParams: Promise<{ status?: string }>;
}

export default async function AjustesPage({ searchParams }: AjustesPageProps) {
  const params = await searchParams;
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;

  if (!session || !activeOrg) {
    return null;
  }

  const currentStatus = params.status ?? 'PENDING';
  const adjustments = await listOrgAdjustments(
    activeOrg.organizationId,
    currentStatus === 'ALL' ? undefined : currentStatus,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
            Portaria MTE 671 · Trilha Imutavel
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Fila de Ajustes e Abonos
          </h1>
        </div>

        <div className="flex gap-2 text-xs font-medium">
          {[
            { key: 'PENDING', label: 'Pendentes' },
            { key: 'APPROVED', label: 'Aprovados' },
            { key: 'REJECTED', label: 'Rejeitados' },
            { key: 'ALL', label: 'Todos' },
          ].map((tab) => (
            <a
              key={tab.key}
              href={`/painel/ajustes?status=${tab.key}`}
              className={`rounded-lg border px-3 py-1.5 ${
                currentStatus === tab.key
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </a>
          ))}
        </div>
      </div>

      <AjustesClient
        adjustments={adjustments}
        currentUserId={session.userId}
        currentRole={activeOrg.role}
      />
    </div>
  );
}
