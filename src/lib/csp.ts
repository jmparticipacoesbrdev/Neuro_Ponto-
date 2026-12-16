// Content-Security-Policy por requisição (nonce), usada pelo middleware (Edge runtime).
// Módulo puro, sem 'server-only': o middleware não roda com a condição react-server.

const NONCE_PATTERN = /^[A-Za-z0-9+/]{16,}={0,2}$/;

export const CSP_REPORT_PATH = '/api/csp-report';
export const CSP_REPORT_GROUP = 'csp-endpoint';

const HOST_PATTERN = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;

// Origem pública da requisição (atrás de proxy, request.nextUrl reflete o host interno).
// Host forjado só afeta a própria resposta; valores fora do padrão são descartados.
export function resolveRequestOrigin(headers: Headers, fallbackProtocol: string): string | null {
  const host = headers.get('x-forwarded-host')?.split(',')[0]?.trim() || headers.get('host')?.trim();
  if (!host || !HOST_PATTERN.test(host)) return null;
  const forwarded = headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const protocol =
    forwarded === 'http' || forwarded === 'https' ? forwarded : fallbackProtocol.replace(/:$/, '');
  if (protocol !== 'http' && protocol !== 'https') return null;
  return `${protocol}://${host}`;
}

// Cabeçalho Reporting-Endpoints (Reporting API): URL absoluta da própria origem.
export function buildReportingEndpointsHeader(origin: string): string {
  const url = new URL(origin);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Origem inválida para Reporting-Endpoints.');
  }
  return `${CSP_REPORT_GROUP}="${url.origin}${CSP_REPORT_PATH}"`;
}

export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function supabaseOrigins(supabaseUrl: string | undefined): string[] {
  if (!supabaseUrl) return [];
  try {
    const url = new URL(supabaseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
    const ws = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return [url.origin, `${ws}//${url.host}`];
  } catch {
    return [];
  }
}

export function buildContentSecurityPolicy(input: {
  nonce: string;
  supabaseUrl: string | undefined;
  isDevelopment: boolean;
}): string {
  if (!NONCE_PATTERN.test(input.nonce)) {
    throw new Error('Nonce de CSP inválido.');
  }

  const scriptSrc = ["'self'", `'nonce-${input.nonce}'`, "'strict-dynamic'"];
  if (input.isDevelopment) scriptSrc.push("'unsafe-eval'");

  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', scriptSrc],
    // Atributos style do React/Tailwind exigem 'unsafe-inline' (CSS não executa código).
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'"]],
    ['connect-src', ["'self'", ...supabaseOrigins(input.supabaseUrl)]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
    // report-to (Chrome/Edge) tem precedência; report-uri cobre Firefox/Safari.
    ['report-to', [CSP_REPORT_GROUP]],
    ['report-uri', [CSP_REPORT_PATH]],
  ];

  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}
