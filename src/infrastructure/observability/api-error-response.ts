import 'server-only';
import { NextResponse } from 'next/server';
import { classifyApiError, type ApiErrorOverrides } from '@/lib/api-errors';
import { getRequestId, requestLogger } from './request-context';

function diagnostic(error: unknown): Record<string, unknown> {
  if (error instanceof Error) return { name: error.name, message: error.message };
  if (error !== null && typeof error === 'object') {
    const e = error as Record<string, unknown>;
    return { message: e.message, code: e.code, details: e.details, hint: e.hint };
  }
  return { message: String(error) };
}

/**
 * A04-01: resposta pública padronizada. O erro original vai só para o log (mascarado, com
 * requestId); o corpo traz código e mensagem do catálogo, ou o genérico com requestId.
 */
export async function apiErrorResponse(
  error: unknown,
  route: string,
  overrides?: ApiErrorOverrides,
): Promise<NextResponse> {
  const requestId = await getRequestId();
  const { status, body } = classifyApiError(error, overrides, requestId);
  const log = await requestLogger(route);
  log[status >= 500 ? 'error' : 'warn']('api.error', { status, code: body.code, error: diagnostic(error) });
  return NextResponse.json(body, { status });
}
