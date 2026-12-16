import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activeWrite } from '@/infrastructure/repositories/active-write';
import {
  TotemServiceError,
  enrollBiometricEmbeddingForUser,
} from '@/infrastructure/repositories/totem-repository';

const enrollSchema = z.object({
  employeeId: z.string().uuid(),
  embedding: z.array(z.number().finite()).min(64).max(2048),
  modelVersion: z.string().trim().min(2).max(80).default('facenet-v1'),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_JSON', message: 'JSON inválido.' }, { status: 400 });
  }

  const parsed = enrollSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: 'INVALID_INPUT', message: 'Embedding biométrico inválido.' },
      { status: 400 },
    );
  }

  const scope = await activeWrite(undefined, { table: 'employees', id: parsed.data.employeeId });
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await enrollBiometricEmbeddingForUser(scope.supabase, parsed.data);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json({ code: err.code, message: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { code: 'ENROLL_ERROR', message: 'Erro ao cadastrar template biométrico.' },
      { status: 500 },
    );
  }
}
