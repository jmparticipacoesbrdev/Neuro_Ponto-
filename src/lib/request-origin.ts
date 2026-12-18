// A04-03: política de origem das gravações em /api/* (OWASP CSRF: Origin + Fetch Metadata).
// Sem dependências de servidor: roda no middleware (Edge) e nos testes unitários.

export type OriginDecision = 'allow' | 'reject' | 'skip';

export interface WriteOriginInput {
  method: string;
  pathname: string;
  origin: string | null;
  secFetchSite: string | null;
  allowed: readonly string[];
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// O coletor de relatórios CSP recebe POST do próprio navegador sem Origin confiável.
const EXEMPT_PATHS = new Set(['/api/csp-report']);

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

// Normaliza uma origem (esquema + host em minúsculas + porta não padrão); null se não for origem pura.
export function normalizeOrigin(value: string): string | null {
  const raw = value.trim();
  if (!/^https?:\/\/[^/?#\s]+\/?$/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function evaluateWriteOrigin(input: WriteOriginInput): OriginDecision {
  const method = input.method.toUpperCase();
  if (SAFE_METHODS.has(method)) return 'skip';
  if (!isApiPath(input.pathname) || EXEMPT_PATHS.has(input.pathname)) return 'skip';

  const site = input.secFetchSite?.trim().toLowerCase() || null;

  if (input.origin !== null) {
    const origin = normalizeOrigin(input.origin);
    if (!origin || !input.allowed.includes(origin)) return 'reject';
    // Origin confiável, mas o navegador diz que a requisição veio de outro site: recusa.
    if (site !== null && site !== 'same-origin') return 'reject';
    return 'allow';
  }

  if (site !== null) return site === 'same-origin' ? 'allow' : 'reject';
  // Sem Origin e sem Fetch Metadata: cliente fora do navegador (sem cookies de terceiros).
  return 'allow';
}

export function parseAllowedOrigins(raw: string | undefined | null): { origins: string[]; invalid: string[] } {
  const origins: string[] = [];
  const invalid: string[] = [];
  for (const item of (raw ?? '').split(',')) {
    const value = item.trim();
    if (!value) continue;
    const origin = normalizeOrigin(value);
    // Origem com caminho (https://a.com/app) é recusada para não mascarar erro de configuração.
    if (!origin || /^https?:\/\/[^/]+\/.+/i.test(value)) invalid.push(value);
    else if (!origins.includes(origin)) origins.push(origin);
  }
  return { origins, invalid };
}
