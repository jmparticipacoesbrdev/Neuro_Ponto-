import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';

const createNoticeSchema = z.object({
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(5).max(4000),
  priority: z.enum(['INFO', 'IMPORTANT', 'URGENT']).default('INFO'),
  requiresAck: z.boolean().default(true),
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const archiveNoticeSchema = z.object({
  noticeId: z.string().uuid(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = createNoticeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_INPUT', message: 'Dados do aviso inválidos.', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const scope = await activeWrite();
  if (scope instanceof NextResponse) return scope;

  const { data, error } = await scope.supabase.rpc('create_notice', {
    p_organization_id: scope.organizationId,
    p_title: parsed.data.title,
    p_body: parsed.data.body,
    p_priority: parsed.data.priority,
    p_requires_ack: parsed.data.requiresAck,
    p_company_id: parsed.data.companyId ?? undefined,
    p_branch_id: parsed.data.branchId ?? undefined,
    p_expires_at: parsed.data.expiresAt ?? undefined,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'NOTICE_ERROR';
    const status = code === 'FORBIDDEN' ? 403 : code === 'UNAUTHORIZED' ? 401 : 400;
    return NextResponse.json({ code, message: error.message }, { status });
  }

  return NextResponse.json({ notice: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = archiveNoticeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ code: 'INVALID_INPUT', message: 'ID do aviso inválido.' }, { status: 400 });
  }

  const scope = await activeWrite();
  if (scope instanceof NextResponse) return scope;

  const { data, error } = await scope.supabase.rpc('archive_notice', {
    p_notice_id: parsed.data.noticeId,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'NOTICE_ARCHIVE_ERROR';
    const status = code === 'FORBIDDEN' ? 403 : code === 'NOTICE_NOT_FOUND' ? 404 : 400;
    return NextResponse.json({ code, message: error.message }, { status });
  }

  return NextResponse.json({ notice: data }, { status: 200 });
}
