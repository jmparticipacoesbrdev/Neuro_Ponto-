import Link from 'next/link';
import {
  listSecurityAuditEvents,
  type AuditEventDTO,
  type AuditPage,
} from '@/infrastructure/repositories/audit-repository';
import { getSessionContext } from '@/infrastructure/repositories/session-context';
import { AUDIT_EVENT_LABELS, AUDIT_EVENT_TYPES, isAuditEventType } from '@/lib/audit-events';
import { formatDateTimeInTimeZone } from '@/lib/formatters';

interface AuditoriaPageProps {
  searchParams: Promise<{
    type?: string;
    from?: string;
    to?: string;
    before?: string;
    beforeId?: string;
  }>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZONE = 'America/Sao_Paulo';

// America/Sao_Paulo sem horário de verão desde 2019: limites de dia em -03:00.
function dayStartIso(date: string): string {
  return new Date(`${date}T00:00:00-03:00`).toISOString();
}

function nextDayStartIso(date: string): string {
  return new Date(new Date(`${date}T00:00:00-03:00`).getTime() + 86_400_000).toISOString();
}

const ROLE_LABELS: Record<string, string> = {
  owner: 'proprietário',
  admin: 'administrador',
  hr: 'RH',
  manager: 'gestor',
  employee: 'funcionário',
};

function describe(event: AuditEventDTO, names: AuditPage['names']): string {
  const m = event.metadata;
  const name = (v: unknown) => (typeof v === 'string' ? (names[v] ?? v.slice(0, 8)) : '');
  switch (event.eventType) {
    case 'TOTEM_CREATED':
    case 'TOTEM_REVOKED':
      return `${String(m.name ?? '')} · filial ${name(m.branch_id)}`;
    case 'TOTEM_PIN_SET':
      return `Colaborador ${name(event.targetId)}`;
    case 'KIOSK_UNLOCKED':
      return `${m.scope === 'DEVICE' ? 'Totem' : 'Colaborador'} ${name(m.subject_id)} · ${String(m.failed_count_at_release ?? 0)} falha(s)`;
    case 'TIMESHEET_CLOSED':
    case 'TIMESHEET_SIGNED':
      return `${name(m.employee_id)} · competência ${String(m.reference_month ?? '')}`;
    case 'FISCAL_EXPORTED':
      return `${String(m.export_type ?? '')} ${String(m.period_start ?? '')} a ${String(m.period_end ?? '')} · ${String(m.record_count ?? 0)} registro(s)`;
    case 'PAYROLL_EXPORTED':
      // A09-03: hash abreviado e tamanho do arquivo entregue (eventos antigos não têm).
      return `${String(m.format ?? '').toUpperCase()} ${String(m.reference_month ?? '')} · ${String(m.row_count ?? 0)} linha(s)${m.branch_id ? ` · filial ${name(m.branch_id)}` : ''}${typeof m.file_sha256 === 'string' ? ` · SHA-256 ${m.file_sha256.slice(0, 12)}… · ${String(m.byte_size ?? 0)} bytes` : ''}`;
    case 'TIME_BANK_POLICY_CHANGED':
      return `${String(m.from ?? '')} → ${String(m.to ?? '')}`;
    case 'LGPD_CONSENT_GRANTED':
    case 'LGPD_CONSENT_REVOKED':
      return `${name(m.employee_id)} · termo ${String(m.term_version ?? '')}`;
    case 'MEMBER_ADDED':
      return `Papel ${ROLE_LABELS[String(m.role)] ?? String(m.role ?? '')}`;
    case 'MEMBER_ROLE_CHANGED':
      return `${ROLE_LABELS[String(m.from_role)] ?? ''} → ${ROLE_LABELS[String(m.to_role)] ?? ''}${m.from_active !== m.to_active ? (m.to_active ? ' · reativado' : ' · suspenso') : ''}`;
    case 'KEY_ROTATED':
      return m.key === 'BIOMETRIC_ENCRYPTION_KEY'
        ? `Chave biométrica · segredos TOTP: ${String(m.totem_devices ?? 0)} · templates: ${String(m.biometric_templates ?? 0)}`
        : 'Chave de integridade (HMAC) do servidor';
  }
}

export default async function AuditoriaPage({ searchParams }: AuditoriaPageProps) {
  const params = await searchParams;
  const session = await getSessionContext();
  const activeOrg = session?.activeOrg;
  if (!session || !activeOrg) return null;

  const eventType = params.type && isAuditEventType(params.type) ? params.type : null;
  const from = params.from && DATE.test(params.from) ? params.from : null;
  const to = params.to && DATE.test(params.to) ? params.to : null;
  const cursor =
    params.before && params.beforeId && UUID.test(params.beforeId) && !Number.isNaN(Date.parse(params.before))
      ? { before: new Date(params.before).toISOString(), beforeId: params.beforeId }
      : null;

  let page: AuditPage | null = null;
  let loadError = false;
  try {
    page = await listSecurityAuditEvents({
      organizationId: activeOrg.organizationId,
      eventType,
      fromIso: from ? dayStartIso(from) : null,
      toIso: to ? nextDayStartIso(to) : null,
      cursor,
    });
  } catch {
    loadError = true;
  }

  const nextHref = (() => {
    if (!page?.nextCursor) return null;
    const q = new URLSearchParams();
    if (eventType) q.set('type', eventType);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    q.set('before', page.nextCursor.before);
    q.set('beforeId', page.nextCursor.beforeId);
    return `/painel/auditoria?${q.toString()}`;
  })();

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">
          Segurança · Trilha append-only
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">
          Auditoria — {activeOrg.organizationName}
        </h1>
      </div>

      <form
        method="GET"
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="auditoria-tipo" className="text-xs font-medium text-slate-600">
            Evento
          </label>
          <select
            id="auditoria-tipo"
            name="type"
            defaultValue={eventType ?? ''}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          >
            <option value="">Todos os eventos</option>
            {AUDIT_EVENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {AUDIT_EVENT_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="auditoria-de" className="text-xs font-medium text-slate-600">
            De
          </label>
          <input
            id="auditoria-de"
            name="from"
            type="date"
            defaultValue={from ?? ''}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="auditoria-ate" className="text-xs font-medium text-slate-600">
            Até
          </label>
          <input
            id="auditoria-ate"
            name="to"
            type="date"
            defaultValue={to ?? ''}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
        >
          Filtrar
        </button>
      </form>

      {loadError && (
        <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          Não foi possível carregar a trilha de auditoria.
        </p>
      )}

      {page && (
        <section
          aria-labelledby="auditoria-eventos-titulo"
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
        >
          <h2
            id="auditoria-eventos-titulo"
            className="border-b border-slate-200 px-5 py-4 text-base font-semibold text-slate-900"
          >
            Eventos {cursor ? '(continuação)' : 'mais recentes'}
          </h2>
          {page.events.length === 0 ? (
            <p className="px-5 py-6 text-sm text-slate-600">Nenhum evento para os filtros.</p>
          ) : (
            <div
              className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              role="region"
              aria-labelledby="auditoria-eventos-titulo"
              tabIndex={0}
            >
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                  <tr>
                    <th scope="col" className="px-3 py-2">Data/hora</th>
                    <th scope="col" className="px-3 py-2">Evento</th>
                    <th scope="col" className="px-3 py-2">Detalhes</th>
                    <th scope="col" className="px-3 py-2">Autor</th>
                    <th scope="col" className="px-3 py-2">Request ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {page.events.map((event) => (
                    <tr key={event.id}>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-700">
                        {formatDateTimeInTimeZone(event.occurredAt, ZONE)}
                      </td>
                      <th scope="row" className="px-3 py-2 font-medium text-slate-900">
                        {AUDIT_EVENT_LABELS[event.eventType]}
                      </th>
                      <td className="px-3 py-2 text-slate-700">{describe(event, page!.names)}</td>
                      <td className="px-3 py-2 text-slate-700">
                        {event.actorEmail ?? (event.actorUserId ? 'Usuário externo' : 'Sistema/operação')}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-slate-600">
                        {event.requestId ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex justify-between gap-3 border-t border-slate-200 px-5 py-3 text-sm">
            {cursor ? (
              <Link href="/painel/auditoria" className="font-medium text-indigo-700 hover:underline">
                Voltar ao início
              </Link>
            ) : (
              <span />
            )}
            {nextHref && (
              <Link href={nextHref} className="font-medium text-indigo-700 hover:underline">
                Carregar mais
              </Link>
            )}
          </div>
        </section>
      )}

      <p className="text-xs text-slate-600">
        Registros imutáveis (inclusão apenas). Guarda legal mínima de 5 anos. Não contém CPF, PIN
        nem segredos; o motivo de desbloqueios fica na tabela de origem.
      </p>
    </div>
  );
}
