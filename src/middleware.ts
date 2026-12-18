import { NextResponse, type NextRequest } from 'next/server';
import { ACTIVE_ORG_COOKIE, ACTIVE_ORG_HEADER, activeOrgHeaderConflict } from '@/lib/active-org';
import {
  buildContentSecurityPolicy,
  buildReportingEndpointsHeader,
  generateCspNonce,
  resolveRequestOrigin,
} from '@/lib/csp';
import { updateSession } from '@/infrastructure/supabase/middleware';
import { REQUEST_ID_HEADER, resolveRequestId } from '@/lib/request-id';
import { evaluateWriteOrigin, parseAllowedOrigins } from '@/lib/request-origin';

// A04-03: origens configuradas (validadas no boot por env.ts). Em dev, sem APP_ORIGINS,
// vale a origem da própria requisição; em produção, lista vazia recusa toda gravação.
const CONFIGURED_ORIGINS = parseAllowedOrigins(process.env.APP_ORIGINS).origins;

function allowedOrigins(request: NextRequest): string[] {
  if (CONFIGURED_ORIGINS.length > 0 || process.env.NODE_ENV === 'production') return CONFIGURED_ORIGINS;
  const own = resolveRequestOrigin(request.headers, request.nextUrl.protocol);
  return own ? parseAllowedOrigins(own).origins : [];
}

// CSP com nonce por requisição: o Next.js lê o cabeçalho Content-Security-Policy da
// requisição e aplica o nonce aos próprios scripts durante o render dinâmico.
export async function middleware(request: NextRequest) {
  // A04-03: gravação vinda de outra origem é recusada antes de tocar na sessão (sem Set-Cookie).
  const originDecision = evaluateWriteOrigin({
    method: request.method,
    pathname: request.nextUrl.pathname,
    origin: request.headers.get('origin'),
    secFetchSite: request.headers.get('sec-fetch-site'),
    allowed: allowedOrigins(request),
  });
  if (originDecision === 'reject') {
    return NextResponse.json(
      { code: 'ORIGIN_REJECTED', message: 'Origem da requisição não autorizada.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  // A02-04: gravação de uma aba que mostrava outra organização (o cookie mudou em outra aba).
  if (
    activeOrgHeaderConflict({
      method: request.method,
      pathname: request.nextUrl.pathname,
      header: request.headers.get(ACTIVE_ORG_HEADER),
      cookie: request.cookies.get(ACTIVE_ORG_COOKIE)?.value,
    })
  ) {
    return NextResponse.json(
      { code: 'ORG_CHANGED', message: 'A organização ativa mudou em outra aba. Recarregue a página.' },
      { status: 409, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const nonce = generateCspNonce();
  const csp = buildContentSecurityPolicy({
    nonce,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    isDevelopment: process.env.NODE_ENV === 'development',
  });

  const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);

  const response = await updateSession(request, requestHeaders);
  response.headers.set('Content-Security-Policy', csp);
  response.headers.set(REQUEST_ID_HEADER, requestId);
  const origin = resolveRequestOrigin(request.headers, request.nextUrl.protocol);
  if (origin) {
    response.headers.set('Reporting-Endpoints', buildReportingEndpointsHeader(origin));
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
