import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';

const batchReviewSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    reviewNote: z.string().trim().max(500).nullable().optional(),
    items: z
      .array(
        z.object({
          kind: z.enum(['ADJUSTMENT', 'VACATION']),
          id: z.string().uuid(),
        }),
      )
      .min(1)
      .max(50),
  })
  .refine(
    (data) =>
      data.decision !== 'REJECTED' || (data.reviewNote !== undefined && data.reviewNote !== null && data.reviewNote.length >= 5),
    {
      message: 'Informe um motivo de rejeição com pelo menos 5 caracteres.',
      path: ['reviewNote'],
    },
  );

function sanitizeRpcFailure(err: { message?: string } | null): string {
  const rawMessage = err?.message ?? '';
  const code = rawMessage.split(':')[0]?.trim() ?? '';
  switch (code) {
    case 'SELF_APPROVAL_FORBIDDEN':
      return 'Autoaprovação bloqueada por segregação de funções.';
    case 'FORBIDDEN':
      return 'Sem permissão para revisar este item.';
    case 'ALREADY_REVIEWED':
      return 'Solicitação já finalizada anteriormente.';
    case 'PERIOD_CLOSED':
      return 'Competência fechada: alteração bloqueada.';
    case 'REVIEW_NOTE_REQUIRED':
      return 'Motivo de rejeição obrigatório (mínimo 5 caracteres).';
    default:
      return 'Não foi possível processar esta solicitação.';
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = batchReviewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { message: parsed.error.issues[0]?.message ?? 'Dados de revisão em lote inválidos.' },
      { status: 400 },
    );
  }

  const scope = await activeWrite();
  if (scope instanceof NextResponse) return scope;
  const { supabase, organizationId } = scope;

  const succeeded: Array<{ kind: 'ADJUSTMENT' | 'VACATION'; id: string }> = [];
  const failed: Array<{ kind: 'ADJUSTMENT' | 'VACATION'; id: string; message: string }> = [];

  // A03-03: itens de outra organização falham com a mesma mensagem de um inexistente.
  const visibleIds = async (table: 'punch_adjustments' | 'vacation_requests', kind: 'ADJUSTMENT' | 'VACATION') => {
    const ids = parsed.data.items.filter((i) => i.kind === kind).map((i) => i.id);
    if (ids.length === 0) return new Set<string>();
    const { data, error } = await supabase.from(table).select('id').eq('organization_id', organizationId).in('id', ids);
    if (error) return null;
    return new Set((data ?? []).map((r) => r.id));
  };
  const [adjustments, vacations] = await Promise.all([
    visibleIds('punch_adjustments', 'ADJUSTMENT'),
    visibleIds('vacation_requests', 'VACATION'),
  ]);
  if (!adjustments || !vacations) {
    return NextResponse.json({ message: 'Falha ao validar as solicitações.' }, { status: 503 });
  }

  for (const item of parsed.data.items) {
    if (!(item.kind === 'ADJUSTMENT' ? adjustments : vacations).has(item.id)) {
      failed.push({ kind: item.kind, id: item.id, message: 'Solicitação não encontrada.' });
      continue;
    }
    if (item.kind === 'ADJUSTMENT') {
      const { error } = await supabase.rpc('review_punch_adjustment', {
        p_adjustment_id: item.id,
        p_decision: parsed.data.decision,
        p_review_note: parsed.data.reviewNote ?? undefined,
      });
      if (error) {
        failed.push({ kind: item.kind, id: item.id, message: sanitizeRpcFailure(error) });
      } else {
        succeeded.push(item);
      }
    } else {
      const { error } = await supabase.rpc('review_vacation_request', {
        p_vacation_id: item.id,
        p_decision: parsed.data.decision,
        p_review_note: parsed.data.reviewNote ?? undefined,
      });
      if (error) {
        failed.push({ kind: item.kind, id: item.id, message: sanitizeRpcFailure(error) });
      } else {
        succeeded.push(item);
      }
    }
  }

  return NextResponse.json({ succeeded, failed }, { status: 200 });
}
