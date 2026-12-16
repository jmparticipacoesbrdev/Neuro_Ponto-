import 'server-only';
import { z } from 'zod';
import type { AuditEventType } from '@/lib/audit-events';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

export interface AuditEventDTO {
  id: string;
  occurredAt: string;
  eventType: AuditEventType;
  companyId: string | null;
  targetTable: string;
  targetId: string | null;
  requestId: string | null;
  metadata: Record<string, unknown>;
  actorUserId: string | null;
  actorEmail: string | null;
}

export interface AuditPage {
  events: AuditEventDTO[];
  nextCursor: { before: string; beforeId: string } | null;
  names: Record<string, string>;
}

const rowSchema = z.object({
  id: z.string().uuid(),
  occurred_at: z.string(),
  event_type: z.string(),
  company_id: z.string().uuid().nullable(),
  target_table: z.string(),
  target_id: z.string().uuid().nullable(),
  request_id: z.string().nullable(),
  metadata: z.record(z.unknown()),
  actor_user_id: z.string().uuid().nullable(),
  actor_email: z.string().nullable(),
});

const PAGE_SIZE = 50;

export async function listSecurityAuditEvents(input: {
  organizationId: string;
  eventType: AuditEventType | null;
  fromIso: string | null;
  toIso: string | null;
  cursor: { before: string; beforeId: string } | null;
}): Promise<AuditPage> {
  const db = await createSupabaseServerClient();
  const { data, error } = await db.rpc('list_security_audit_events', {
    p_organization_id: input.organizationId,
    p_event_type: input.eventType ?? undefined,
    p_from: input.fromIso ?? undefined,
    p_to: input.toIso ?? undefined,
    p_before_occurred_at: input.cursor?.before,
    p_before_id: input.cursor?.beforeId,
    p_limit: PAGE_SIZE + 1,
  });
  if (error) throw new Error('Falha ao carregar a trilha de auditoria.');

  const rows = z.array(rowSchema).parse(data ?? []);
  const page = rows.slice(0, PAGE_SIZE);
  const events: AuditEventDTO[] = page.map((r) => ({
    id: r.id,
    occurredAt: r.occurred_at,
    eventType: r.event_type as AuditEventType,
    companyId: r.company_id,
    targetTable: r.target_table,
    targetId: r.target_id,
    requestId: r.request_id,
    metadata: r.metadata,
    actorUserId: r.actor_user_id,
    actorEmail: r.actor_email,
  }));
  const last = events.at(-1);

  // Nomes legíveis (colaboradores, empresas, filiais, totens) lidos via RLS da sessão.
  const ids = new Set<string>();
  for (const e of events) {
    for (const key of ['employee_id', 'branch_id', 'subject_id']) {
      const v = e.metadata[key];
      if (typeof v === 'string') ids.add(v);
    }
    if (e.companyId) ids.add(e.companyId);
    if (e.targetId) ids.add(e.targetId);
  }
  const list = [...ids];
  const names: Record<string, string> = {};
  if (list.length) {
    const [employees, companies, branches, totems] = await Promise.all([
      db.from('employees').select('id, full_name').eq('organization_id', input.organizationId).in('id', list),
      db.from('companies').select('id, trade_name').eq('organization_id', input.organizationId).in('id', list),
      db.from('branches').select('id, name').eq('organization_id', input.organizationId).in('id', list),
      db.from('totem_devices').select('id, name').eq('organization_id', input.organizationId).in('id', list),
    ]);
    for (const e of employees.data ?? []) names[e.id] = e.full_name;
    for (const c of companies.data ?? []) names[c.id] = c.trade_name;
    for (const b of branches.data ?? []) names[b.id] = b.name;
    for (const t of totems.data ?? []) names[t.id] = t.name;
  }

  return {
    events,
    nextCursor: rows.length > PAGE_SIZE && last ? { before: last.occurredAt, beforeId: last.id } : null,
    names,
  };
}
