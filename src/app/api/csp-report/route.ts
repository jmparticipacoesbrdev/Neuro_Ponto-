import { requestLogger } from '@/infrastructure/observability/request-context';
import { NextResponse } from 'next/server';
import { CSP_REPORT_CONTENT_TYPES, normalizeCspReports } from '@/lib/csp-report';
import { clientIpKey } from '@/infrastructure/security/client-ip';
import { FixedWindowRateLimiter } from '@/lib/rate-limit';
import { BodyTooLargeError, readBodyWithLimit } from '@/lib/read-body';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 64 * 1024;

// Rate limit por instância (memória): 30 req/min por IP e teto de 600 req/min no total,
// que também vale para quem forja X-Forwarded-For. Protege o volume de logs; o rate limit
// distribuído continua sendo papel do edge/WAF em produção.
const limiter = new FixedWindowRateLimiter({
  windowMs: 60_000,
  perKeyLimit: 30,
  globalLimit: 600,
  maxKeys: 10_000,
});

// A04-04: IP conforme TRUSTED_PROXY_COUNT (o primeiro item do X-Forwarded-For é do cliente).
function clientKey(request: Request): string {
  return clientIpKey(request.headers);
}

// Coletor de violações de CSP (report-to e report-uri). O navegador envia sem sessão,
// então nada é gravado no banco: cada violação vira uma linha de log JSON estruturado
// ("type":"csp-violation") para a plataforma de logs/alertas em produção.
export async function POST(request: Request) {
  const limit = limiter.hit(clientKey(request));
  if (!limit.allowed) {
    if (limit.firstRejectionInWindow) {
      // Uma linha por janela e motivo, sem IP (dado pessoal) e sem o corpo
      (await requestLogger('/api/csp-report')).warn('csp.report-rate-limited', {
        type: 'csp-report-rate-limited',
        reason: limit.reason,
      });
    }
    return new NextResponse(null, {
      status: 429,
      headers: { 'Retry-After': String(limit.retryAfterSeconds ?? 60) },
    });
  }

  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!(CSP_REPORT_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    return new NextResponse(null, { status: 415 });
  }

  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) {
    return new NextResponse(null, { status: 413 });
  }
  // A04-02: o limite vale durante a leitura, inclusive sem Content-Length declarado.
  let text: string;
  try {
    text = await readBodyWithLimit(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return new NextResponse(null, { status: 413 });
    return new NextResponse(null, { status: 400 });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 400 });
  }

  const reports = normalizeCspReports(body, contentType);
  if (reports.length === 0) {
    return new NextResponse(null, { status: 400 });
  }

  const log = await requestLogger('/api/csp-report');
  for (const report of reports) {
    log.warn('csp.violation', { type: 'csp-violation', ...report });
  }
  return new NextResponse(null, { status: 204 });
}
