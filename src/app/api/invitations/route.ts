import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';

const createInviteSchema = z.object({
  employeeId: z.string().uuid(),
  expiresHours: z.number().int().min(1).max(720).default(72),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'JSON invalido.' }, { status: 400 });
  }

  const parsed = createInviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ message: 'Parametros de convite invalidos.' }, { status: 400 });
  }

  const scope = await activeWrite(undefined, { table: 'employees', id: parsed.data.employeeId });
  if (scope instanceof NextResponse) return scope;
  const { supabase } = scope;

  const { data, error } = await supabase.rpc('create_employee_invitation', {
    p_employee_id: parsed.data.employeeId,
    p_expires_hours: parsed.data.expiresHours,
  });

  if (error) {
    const code = error.message.split(':')[0]?.trim() ?? 'INVITE_ERROR';
    if (code === 'FORBIDDEN') {
      return NextResponse.json({ code, message: 'Sem permissao para gerar convite.' }, { status: 403 });
    }
    if (code === 'EMPLOYEE_ALREADY_LINKED') {
      return NextResponse.json(
        { code, message: 'Este colaborador ja possui conta vinculada.' },
        { status: 409 },
      );
    }
    return NextResponse.json({ code, message: error.message }, { status: 422 });
  }

  return NextResponse.json({ invitation: data }, { status: 201 });
}
