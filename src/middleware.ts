import type { NextRequest } from 'next/server';
import {
  buildContentSecurityPolicy,
  buildReportingEndpointsHeader,
  generateCspNonce,
  resolveRequestOrigin,
} from '@/lib/csp';
import { updateSession } from '@/infrastructure/supabase/middleware';

// CSP com nonce por requisição: o Next.js lê o cabeçalho Content-Security-Policy da
// requisição e aplica o nonce aos próprios scripts durante o render dinâmico.
export async function middleware(request: NextRequest) {
  const nonce = generateCspNonce();
  const csp = buildContentSecurityPolicy({
    nonce,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    isDevelopment: process.env.NODE_ENV === 'development',
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);

  const response = await updateSession(request, requestHeaders);
  response.headers.set('Content-Security-Policy', csp);
  const origin = resolveRequestOrigin(request.headers, request.nextUrl.protocol);
  if (origin) {
    response.headers.set('Reporting-Endpoints', buildReportingEndpointsHeader(origin));
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
